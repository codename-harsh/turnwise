import EmbeddedPostgres from 'embedded-postgres';
import { chmodSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clinicDay, Desk, HybridClock, MemoryStorage, newId, RejectedError, sessionId, type ClinicInfo, type EventBody, type QueueEvent, type SyncResponse } from '@turnwise/core';
import { createApp } from '../src/app.ts';
import type { PushMessage } from '../src/alerts.ts';
import type { Db } from '../src/db.ts';
import { openDb } from '../src/local-db.ts';

/** TEST_DATABASE=postgres starts a real server, which is needed to test writers that race. */
export async function testDb(): Promise<{ db: Db; realPostgres: boolean; close: () => Promise<void> }> {
  if (process.env.TEST_DATABASE_URL) {
    const db = await openDb(process.env.TEST_DATABASE_URL);
    return { db, realPostgres: true, close: () => db.close() };
  }
  if (process.env.TEST_DATABASE !== 'postgres') {
    const db = await openDb(undefined, 'memory://');
    return { db, realPostgres: false, close: () => db.close() };
  }
  const port = 40_000 + Math.floor(Math.random() * 20_000);
  const folder = mkdtempSync(join(tmpdir(), 'turnwise-'));
  chmodSync(folder, 0o777); // when run as root, PostgreSQL itself runs as another user
  const server = new EmbeddedPostgres({ databaseDir: join(folder, 'db'), user: 'postgres', password: 'postgres', port, persistent: false, onLog: () => {} });
  await server.initialise();
  await server.start();
  const db = await openDb(`postgres://postgres:postgres@127.0.0.1:${port}/postgres`);
  return { db, realPostgres: true, close: async () => { await db.close(); await server.stop(); } };
}

interface Call { method?: string; url: string; payload?: unknown; cookies?: Record<string, string> }
export interface Reply { statusCode: number; body: string; json: <T = any>() => T; secret: string | undefined }

/** One running server. Several can share a database, as they do in production. */
export async function testApp(db: Db, extra = {}) {
  const sent: PushMessage[] = [];
  const phone = { reachable: true, subscribed: true };
  const app = await createApp({
    db, strictLimit: 10_000, pollMs: 50, clientAddress: () => 'test',
    push: { publicKey: 'test', send: async (_s, m) => { if (!phone.reachable) throw new Error('push service down'); if (phone.subscribed) sent.push(m); return phone.subscribed; } },
    ...extra,
  });
  const call = async (what: Call | string): Promise<Reply> => {
    const { method = 'GET', url, payload, cookies = {} } = typeof what === 'string' ? { url: what } as Call : what;
    const response = await app.request(url, {
      method, ...(payload !== undefined && { body: JSON.stringify(payload) }),
      headers: { 'Content-Type': 'application/json', Cookie: Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ') },
    });
    const body = await response.text();
    return { statusCode: response.status, body, json: () => JSON.parse(body), secret: /turnwise_desk=([^;]+)/.exec(response.headers.get('set-cookie') ?? '')?.[1] };
  };
  return { app, call, sent, phone };
}
export type CallServer = Awaited<ReturnType<typeof testApp>>['call'];

export async function createClinic(call: CallServer, name = 'Test Clinic') {
  const r = await call({ method: 'POST', url: '/api/clinics', payload: { name, doctor: 'Dr Test', averageMinutes: 6, deviceName: 'Front desk' } });
  const { clinic, device, recoveryKey } = r.json<{ clinic: ClinicInfo; device: { id: string; lane: string; clinicId: string }; recoveryKey: string }>();
  return { clinic, recoveryKey, desk: remoteDesk(call, device, r.secret!, clinic.queues[0]!.id) };
}

export function remoteDesk(call: CallServer, device: { id: string; lane: string }, secret: string, queueId: string) {
  const cookies = { turnwise_desk: secret };
  const clock = new HybridClock(device.id);
  const session = sessionId(queueId, clinicDay(Date.now()));
  const event = (body: EventBody, at = Date.now()): QueueEvent => ({ id: newId(16), device: device.id, hlc: clock.tick(at), at, body });
  const post = (events: unknown[], cursor = 0, name = session) => call({ method: 'POST', url: '/api/sync', cookies, payload: { session: name, cursor, events } });
  const client = new Desk({ ...device, queueId }, new MemoryStorage(), async (request) => {
    const r = await call({ method: 'POST', url: '/api/sync', cookies, payload: request });
    if (r.statusCode === 401) throw new RejectedError();
    if (r.statusCode !== 200) throw new Error(r.body);
    return r.json<SyncResponse>();
  });
  return { device, cookies, session, event, post, client };
}

/** Reads a live stream into a string until stopped. */
export function readStream(app: { request: (url: string) => Response | Promise<Response> }, url: string) {
  const seen = { text: '', ended: false };
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  void (async () => {
    reader = (await app.request(url)).body!.getReader();
    for (let r = await reader.read(); !r.done; r = await reader.read()) seen.text += new TextDecoder().decode(r.value);
    seen.ended = true;
  })();
  return { seen, stop: () => reader?.cancel() };
}
export const until = async (check: () => boolean, ms = 5_000) => {
  const end = Date.now() + ms;
  while (!check()) { if (Date.now() > end) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 15)); }
};
