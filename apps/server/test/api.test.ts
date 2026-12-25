import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { newId, type QueueEvent } from '@turnwise/core';
import { isPushService } from '../src/app.ts';
import { laneName } from '../src/clinics.ts';
import { createClinic, remoteDesk, testApp, testDb, until } from './helpers.ts';

let database: Awaited<ReturnType<typeof testDb>>;
let server: Awaited<ReturnType<typeof testApp>>;
let app: FastifyInstance;
beforeAll(async () => { database = await testDb(); server = await testApp(database.db); app = server.app; });
afterAll(async () => { await app.close(); await database.close(); });

const tokenOf = (e: QueueEvent | null) => (e!.body as { token: string }).token;
const patient = async (token: string) => (await app.inject(`/api/t/${token}`)).json();
const subscription = { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: 'key', auth: 'auth' } };

describe('desks', () => {
  it('needs a paired desk to read or change a queue', async () => {
    const { desk } = await createClinic(app);
    expect((await app.inject({ method: 'POST', url: '/api/sync', payload: { session: desk.session, cursor: 0, events: [] } })).statusCode).toBe(401);
    const other = await createClinic(app, 'Other');
    expect((await other.desk.post([], 0, desk.session)).statusCode).toBe(400);
  });

  it('pairs once per code, gives a new lane, and works with the recovery key', async () => {
    const { desk, recoveryKey } = await createClinic(app);
    const { code } = (await app.inject({ method: 'POST', url: '/api/pair-codes', cookies: desk.cookies })).json();
    const pair = (value: string) => app.inject({ method: 'POST', url: '/api/pair', payload: { code: value, deviceName: 'Phone' } });
    expect((await pair(code)).json().device.lane).toBe('B');
    expect((await pair(code)).statusCode).toBe(400);
    expect((await pair(recoveryKey)).json().device.lane).toBe('C');
    expect([0, 25, 26, 27, 52].map(laneName)).toEqual(['A', 'Z', 'AA', 'AB', 'BA']);
  });

  it('a removed desk stops at once', async () => {
    const { desk } = await createClinic(app);
    await app.inject({ method: 'DELETE', url: `/api/devices/${desk.device.id}`, cookies: desk.cookies });
    await desk.client.sync();
    expect(desk.client.getSnapshot().removed).toBe(true);
  });

  it('refuses events that pretend to come from another desk, and dates far away', async () => {
    const { desk } = await createClinic(app);
    const good = desk.event({ type: 'issue', token: newId(), lane: 'A', n: 1 });
    expect((await desk.post([{ ...good, device: 'someone-else' }])).statusCode).toBe(400);
    expect((await desk.post([{ ...good, body: { type: 'nonsense' } }])).statusCode).toBe(400);
    expect((await desk.post([], 0, `${desk.device.clinicId}:2020-01-01`)).statusCode).toBe(400);
  });
});

describe('sync', () => {
  it('stores a repeated batch once', async () => {
    const { desk } = await createClinic(app);
    const events = [1, 2, 3].map((n) => desk.event({ type: 'issue', token: newId(), lane: 'A', n }));
    await desk.post(events);
    const again = (await desk.post([...events, ...events])).json();
    expect(again.events).toHaveLength(3);
    expect(again.cursor).toBe(3);
  });

  it('a reader that follows the cursor never misses an event while desks write at the same time', async () => {
    const { desk } = await createClinic(app);
    const seen = new Set<string>();
    let cursor = 0, writing = true;
    const reader = (async () => {
      for (let last = false; !last;) {
        last = !writing;
        const r = (await desk.post([], cursor)).json();
        r.events.forEach((e: QueueEvent) => seen.add(e.id));
        cursor = r.cursor;
      }
    })();
    const all = Array.from({ length: 120 }, (_, i) => desk.event({ type: 'issue', token: newId(), lane: 'A', n: i + 1 }));
    await Promise.all(all.map((e) => desk.post([e], 1_000_000)));
    writing = false;
    await reader;
    expect(seen.size).toBe(120);
    expect(cursor).toBe(120);
  });

  it('continues after a restart with nothing in memory', async () => {
    const { desk } = await createClinic(app);
    const token = tokenOf(await desk.client.issue());
    await desk.client.next(); await desk.client.sync();
    const restarted = await testApp(database.db);
    expect((await restarted.app.inject(`/api/t/${token}`)).json()).toMatchObject({ label: '1', status: 'serving' });
    await restarted.app.close();
    desk.client.stop();
  });
});

describe('patients', () => {
  it('see their own place and nothing about others', async () => {
    const { desk } = await createClinic(app);
    const tokens = [];
    for (let i = 0; i < 3; i++) tokens.push(tokenOf(await desk.client.issue()));
    await desk.client.next(); await desk.client.sync();
    const view = await patient(tokens[2]!);
    expect(view).toMatchObject({ label: '3', status: 'waiting', nowServing: '1', prediction: { ahead: 2 } });
    expect(JSON.stringify(view)).not.toContain(tokens[0]);
    expect((await app.inject(`/api/t/${newId()}`)).statusCode).toBe(404);
    desk.client.stop();
  });

  it('can say they arrived or cancel, and the desk hears about it', async () => {
    const { desk } = await createClinic(app);
    const [a, b] = [tokenOf(await desk.client.issue()), tokenOf(await desk.client.issue())];
    await desk.client.sync();
    const act = (t: string, action: string) => app.inject({ method: 'POST', url: `/api/t/${t}/action`, payload: { action } });
    expect((await act(a, 'arrive')).json().arrived).toBe(true);
    expect((await act(b, 'leave')).json().status).toBe('left');
    await desk.client.sync();
    const { state } = desk.client.getSnapshot();
    expect(state.queue).toEqual([a]);
    expect(state.tokens.get(a)!.arrivedAt).toBeDefined();
    desk.client.stop();
  });

  it('get live updates', async () => {
    const { desk } = await createClinic(app);
    const token = tokenOf(await desk.client.issue());
    await desk.client.sync();
    const url = await app.listen({ port: 0, host: '127.0.0.1' });
    const stop = new AbortController();
    let text = '';
    const reading = fetch(`${url}/api/t/${token}/live`, { signal: stop.signal }).then(async (r) => { for await (const chunk of r.body!) text += new TextDecoder().decode(chunk as Uint8Array); }).catch(() => {});
    await until(() => text.includes('"status":"waiting"'));
    await desk.client.next(); await desk.client.sync();
    await until(() => text.includes('"status":"serving"'));
    stop.abort(); await reading;
    desk.client.stop();
  });
});

describe('alerts', () => {
  const subscribe = (token: string, travelMinutes: number) => app.inject({ method: 'POST', url: `/api/t/${token}/alerts`, payload: { subscription, travelMinutes, lang: 'en' } });
  const titles = (token: string) => server.sent.filter((m) => m.url.endsWith(token)).map((m) => m.title);

  it('says leave, then your turn, once each', async () => {
    const { desk } = await createClinic(app);
    for (let i = 0; i < 6; i++) await desk.client.issue();
    const token = tokenOf(await desk.client.issue());
    await desk.client.next(); await desk.client.sync();
    await subscribe(token, 0);
    await new Promise((r) => setTimeout(r, 100));
    expect(titles(token)).toEqual([]);
    await subscribe(token, 60); // an hour away: already time to go
    await until(() => titles(token).length === 1);
    await desk.client.act({ type: 'call', token }); await desk.client.sync();
    await until(() => titles(token).length === 2);
    await desk.client.issue(); await desk.client.sync();
    await new Promise((r) => setTimeout(r, 100));
    expect(titles(token)).toEqual(['Time to leave', 'It is your turn']);
    desk.client.stop();
  });

  it('tries again after the push service fails', async () => {
    const { desk } = await createClinic(app);
    const token = tokenOf(await desk.client.issue());
    await desk.client.next(); await desk.client.sync();
    server.phone.reachable = false;
    await subscribe(token, 10);
    await new Promise((r) => setTimeout(r, 100));
    expect(titles(token)).toEqual([]);
    server.phone.reachable = true;
    await desk.client.issue(); await desk.client.sync();
    await until(() => titles(token).length === 1);
    desk.client.stop();
  });

  it('only posts to known push services', () => {
    expect(isPushService('https://fcm.googleapis.com/x')).toBe(true);
    for (const bad of ['http://fcm.googleapis.com/x', 'https://localhost/x', 'https://evil.com/fcm.googleapis.com', 'https://fcm.googleapis.com.evil.com/', 'https://fcm.googleapis.com:8080/', 'x']) expect(isPushService(bad)).toBe(false);
  });
});

it('stats compare promises with reality and stay empty without data', async () => {
  const { desk, clinic } = await createClinic(app);
  const stats = async () => (await app.inject({ url: '/api/stats', cookies: desk.cookies })).json();
  expect(await stats()).toMatchObject({ served: 0, medianConsultMinutes: null, first: { samples: 0, errorMinutes: null } });
  const now = Date.now();
  const tokens = [newId(), newId()];
  const early = now - 30 * 60_000;
  await desk.post([
    ...tokens.map((token, i) => desk.event({ type: 'issue', token, lane: 'A', n: i + 1 }, early)),
    desk.event({ type: 'call', token: tokens[0]! }, early + 60_000), desk.event({ type: 'arrive', token: tokens[1]! }, early + 5 * 60_000), desk.event({ type: 'call', token: tokens[1]! }, early + 9 * 60_000),
  ]);
  await database.db.query(`INSERT INTO predictions VALUES ($1, $2, 'first', $3, 1, $4, $5, $6)`, [tokens[1], desk.session, early, early + 5 * 60_000, early + 7 * 60_000, early + 12 * 60_000]);
  expect(await stats()).toMatchObject({ served: 1, medianConsultMinutes: 8, medianClinicWaitMinutes: 4, first: { samples: 1, errorMinutes: 2, simpleGuessErrorMinutes: 3, insideRangePercent: 100 } });
  void clinic;
});

it('two offline desks of one clinic end up equal through the real server', async () => {
  const { desk: a } = await createClinic(app);
  const { code } = (await app.inject({ method: 'POST', url: '/api/pair-codes', cookies: a.cookies })).json();
  const r = await app.inject({ method: 'POST', url: '/api/pair', payload: { code, deviceName: 'B' } });
  const b = remoteDesk(app, r.json().device, r.cookies[0]!.value);
  for (let i = 0; i < 5; i++) await a.client.issue();
  await a.client.sync(); await b.client.sync();
  await Promise.all([a.client.next(), b.client.next(), a.client.issue(), b.client.issue()]);
  for (const d of [a, b, a, b]) await d.client.sync();
  const view = (d: typeof a) => { const { state } = d.client.getSnapshot(); return [state.current, ...state.queue].map((t) => state.tokens.get(t!)!.label); };
  expect(view(a)).toEqual(view(b));
  expect([...view(a)].sort()).toEqual(['1', '2', '3', '4', '5', '6', 'B-1']);
  a.client.stop(); b.client.stop();
});
