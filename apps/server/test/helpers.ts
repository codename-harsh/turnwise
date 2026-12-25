import EmbeddedPostgres from 'embedded-postgres';
import { chmodSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { clinicDay, Desk, HybridClock, MemoryStorage, newId, RejectedError, sessionId, type EventBody, type QueueEvent, type SyncResponse } from '@turnwise/core';
import { createApp } from '../src/app.ts';
import type { PushMessage } from '../src/alerts.ts';
import { openDb, type Db } from '../src/db.ts';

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

export async function testApp(db: Db) {
  const sent: PushMessage[] = [];
  const phone = { reachable: true, subscribed: true };
  const app = await createApp({
    db, strictLimit: 10_000, tickMs: 60_000,
    push: { publicKey: 'test', send: async (_s, m) => { if (!phone.reachable) throw new Error('push service down'); if (phone.subscribed) sent.push(m); return phone.subscribed; } },
  });
  return { app, sent, phone };
}

export async function createClinic(app: FastifyInstance, name = 'Test Clinic') {
  const r = await app.inject({ method: 'POST', url: '/api/clinics', payload: { name, doctor: 'Dr Test', averageMinutes: 6, deviceName: 'Front desk' } });
  const { clinic, device, recoveryKey } = r.json();
  return { clinic, recoveryKey, desk: remoteDesk(app, device, r.cookies[0]!.value) };
}

export function remoteDesk(app: FastifyInstance, device: { id: string; lane: string; clinicId: string }, secret: string) {
  const cookies = { turnwise_desk: secret };
  const clock = new HybridClock(device.id);
  const session = sessionId(device.clinicId, clinicDay(Date.now()));
  const event = (body: EventBody, at = Date.now()): QueueEvent => ({ id: newId(16), device: device.id, hlc: clock.tick(at), at, body });
  const post = (events: unknown[], cursor = 0, name = session) => app.inject({ method: 'POST', url: '/api/sync', cookies, payload: { session: name, cursor, events } });
  const client = new Desk(device, new MemoryStorage(), async (request) => {
    const r = await app.inject({ method: 'POST', url: '/api/sync', cookies, payload: { ...request } });
    if (r.statusCode === 401) throw new RejectedError();
    if (r.statusCode !== 200) throw new Error(r.body);
    return r.json<SyncResponse>();
  });
  return { device, cookies, session, event, post, client };
}
export const until = async (check: () => boolean, ms = 5_000) => {
  const end = Date.now() + ms;
  while (!check()) { if (Date.now() > end) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 15)); }
};
