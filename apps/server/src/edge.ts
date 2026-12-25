import { createApp, type App } from './app.ts';
import { postgres } from './db.ts';
import { note, reason } from './logger.ts';

/** The same API as a Supabase Edge Function. Supabase supplies the database address itself. */
declare const Deno: { env: { get(name: string): string | undefined }; serve(handler: (request: Request) => Promise<Response>): void };
declare const EdgeRuntime: { waitUntil(work: Promise<unknown>): void };

let starting: Promise<App> | undefined;
const start = (): Promise<App> => createApp({
  db: postgres(Deno.env.get('SUPABASE_DB_URL')!, 3),
  secureCookies: true,
  logRequests: true,
  contact: 'https://github.com/codename-harsh/turnwise',
  pollMs: 1_500,
  // A worker lives 150 seconds on the free plan. Ending first lets the phone reconnect without an error.
  streamSeconds: 110,
  background: (work) => EdgeRuntime.waitUntil(work),
  clientAddress: (c) => c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown',
});

Deno.serve(async (request) => {
  try {
    return await (await (starting ??= start())).fetch(request);
  } catch (error) {
    starting = undefined; // for example the database was waking up; the next request tries again
    note('error', 'start_failed', { reason: reason(error) });
    return Response.json({ message: 'Starting up. Please try again.' }, { status: 503, headers: { 'Retry-After': '2' } });
  }
});
