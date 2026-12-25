import { existsSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve, type HttpBindings, type ServerType } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { createApp } from './app.ts';
import { openDb } from './local-db.ts';
import { note, reason } from './logger.ts';
import { pageHeaders } from './page-headers.ts';

/** One ordinary server for the API and the pages: a laptop, Docker, or any machine that stays on. */
export async function startServer({ port, databaseUrl, dataDir, production, contact }: {
  port: number; databaseUrl?: string; dataDir?: string; production: boolean; contact?: string;
}) {
  const db = await openDb(databaseUrl, dataDir);
  const app = await createApp({
    db, secureCookies: production, logRequests: production, ...(contact && { contact }),
    clientAddress: (c) => (production && c.req.header('x-forwarded-for')?.split(',')[0]?.trim()) || (c.env as HttpBindings).incoming.socket.remoteAddress || 'unknown',
  });
  const webRoot = fileURLToPath(new URL('../../web/dist', import.meta.url));
  if (existsSync(webRoot)) {
    const root = relative(process.cwd(), webRoot) || '.';
    app.hono.use('*', async (c, next) => {
      await next();
      for (const [name, value] of Object.entries(pageHeaders)) c.header(name, value);
      c.header('Cache-Control', c.req.path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache');
    });
    app.hono.use('*', serveStatic({ root, precompressed: true }));
    // Every page address is handled in the browser. A missing file, with an extension, stays a 404.
    app.hono.get('*', async (c, next) => (/\.\w+$/.test(c.req.path) ? next() : serveStatic({ root, path: 'index.html', precompressed: true })(c, next)));
  }
  const server = await new Promise<ServerType>((resolve) => { const s = serve({ fetch: app.fetch, port, hostname: '0.0.0.0' }, () => resolve(s)); });
  const timer = setInterval(() => void app.tick().catch((error) => note('error', 'tick_failed', { reason: reason(error) })), 15_000);
  return {
    app, db, port: (server.address() as AddressInfo).port,
    async stop() {
      clearInterval(timer);
      app.stop();
      if ('closeAllConnections' in server) server.closeAllConnections(); // live streams never end by themselves
      await new Promise((resolve) => server.close(resolve));
      await db.close();
    },
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const port = Number(process.env.PORT ?? 3000);
  const server = await startServer({
    port, databaseUrl: process.env.DATABASE_URL, production: process.env.NODE_ENV === 'production', contact: process.env.CONTACT,
    dataDir: process.env.DATA_DIR ?? fileURLToPath(new URL('../../../data/pglite', import.meta.url)),
  });
  console.log(`Turnwise is on http://localhost:${port}${process.env.DATABASE_URL ? '' : ' with data in ./data (fine for a laptop, not for a clinic)'}`);
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => void server.stop().then(() => process.exit(0)));
}
