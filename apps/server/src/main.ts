import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.ts';
import { openDb } from './db.ts';

const production = process.env.NODE_ENV === 'production';
const port = Number(process.env.PORT ?? 3000);
const webRoot = fileURLToPath(new URL('../../web/dist', import.meta.url));

const db = await openDb(process.env.DATABASE_URL, process.env.DATA_DIR ?? fileURLToPath(new URL('../../../data/pglite', import.meta.url)));
const app = await createApp({
  db, logger: true, secureCookies: production, trustProxy: production, contact: process.env.CONTACT,
  ...(process.env.REQUESTS_PER_MINUTE && { requestsPerMinute: Number(process.env.REQUESTS_PER_MINUTE) }),
  ...(existsSync(webRoot) && { webRoot }),
});
await app.listen({ port, host: '0.0.0.0' });
if (!process.env.DATABASE_URL) app.log.info('No DATABASE_URL, so data is stored in ./data (fine for a laptop, not for a clinic).');

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    await app.close();
    await db.close();
    process.exit(0);
  });
}
