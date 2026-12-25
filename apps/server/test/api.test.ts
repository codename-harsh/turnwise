import { createECDH, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
// @ts-expect-error it has no types
import ece from 'http_ece';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId, type QueueEvent } from '@turnwise/core';
import { isPushService } from '../src/app.ts';
import { laneName } from '../src/clinics.ts';
import { webPushSender } from '../src/alerts.ts';
import { pageHeaders } from '../src/page-headers.ts';
import { createClinic, readStream, remoteDesk, testApp, testDb, until, type CallServer } from './helpers.ts';

let database: Awaited<ReturnType<typeof testDb>>;
let server: Awaited<ReturnType<typeof testApp>>;
let call: CallServer;
beforeAll(async () => { database = await testDb(); server = await testApp(database.db); call = server.call; });
afterAll(async () => { server.app.stop(); await database.close(); });

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const tokenOf = (e: QueueEvent | null) => (e!.body as { token: string }).token;
const patient = async (token: string) => (await call(`/api/t/${token}`)).json();
const subscription = { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: 'key', auth: 'auth' } };

describe('desks', () => {
  it('needs a paired desk to read or change a queue', async () => {
    const { desk } = await createClinic(call);
    expect((await call({ method: 'POST', url: '/api/sync', payload: { session: desk.session, cursor: 0, events: [] } })).statusCode).toBe(401);
    const other = await createClinic(call, 'Other');
    expect((await other.desk.post([], 0, desk.session)).statusCode).toBe(400);
  });

  it('pairs once per code, gives a new lane, and works with the recovery key', async () => {
    const { desk, recoveryKey } = await createClinic(call);
    const { code } = (await call({ method: 'POST', url: '/api/pair-codes', cookies: desk.cookies })).json();
    const pair = (value: string) => call({ method: 'POST', url: '/api/pair', payload: { code: value, deviceName: 'Phone' } });
    expect((await pair(code)).json().device.lane).toBe('B');
    expect((await pair(code)).statusCode).toBe(400);
    expect((await pair(recoveryKey)).json().device.lane).toBe('C');
    expect([0, 25, 26, 27, 52].map(laneName)).toEqual(['A', 'Z', 'AA', 'AB', 'BA']);
  });

  it('a removed desk stops at once', async () => {
    const { desk } = await createClinic(call);
    await call({ method: 'DELETE', url: `/api/devices/${desk.device.id}`, cookies: desk.cookies });
    await desk.client.sync();
    expect(desk.client.getSnapshot().removed).toBe(true);
  });

  it('refuses events that pretend to come from another desk, and dates far away', async () => {
    const { desk } = await createClinic(call);
    const good = desk.event({ type: 'issue', token: newId(), lane: 'A', n: 1 });
    expect((await desk.post([{ ...good, device: 'someone-else' }])).statusCode).toBe(400);
    expect((await desk.post([{ ...good, body: { type: 'nonsense' } }])).statusCode).toBe(400);
    expect((await desk.post([], 0, desk.session.replace(/:.*/, ':2020-01-01'))).statusCode).toBe(400);
  });
});

describe('roles', () => {
  it('a desk that joined with a code runs the queue but cannot manage the clinic', async () => {
    const { clinic, desk, recoveryKey } = await createClinic(call);
    const pair = async (code: string) => { const r = await call({ method: 'POST', url: '/api/pair', payload: { code, deviceName: 'New' } }); return { role: r.json().device.role, cookies: { turnwise_desk: r.secret! }, device: r.json().device, secret: r.secret! }; };
    const { code } = (await call({ method: 'POST', url: '/api/pair-codes', cookies: desk.cookies })).json();
    const staff = await pair(code);
    expect(staff.role).toBe('desk');
    const queue = clinic.queues[0]!.id;
    for (const [method, url, payload] of [
      ['PUT', '/api/clinic', { name: 'Mine now' }], ['POST', '/api/doctors', { doctor: 'X', averageMinutes: 5 }], ['PUT', `/api/doctors/${queue}`, { doctor: 'X', averageMinutes: 5 }],
      ['DELETE', `/api/doctors/${queue}`, undefined], ['DELETE', `/api/devices/${desk.device.id}`, undefined], ['POST', '/api/pair-codes', undefined],
    ] as const) expect((await call({ method, url, payload, cookies: staff.cookies })).statusCode, `${method} ${url}`).toBe(403);
    const staffDesk = remoteDesk(call, staff.device, staff.secret, queue);
    await staffDesk.client.issue(); await staffDesk.client.next(); await staffDesk.client.sync();
    expect(staffDesk.client.getSnapshot().pending).toBe(0);
    expect((await pair(recoveryKey)).role).toBe('owner');
    staffDesk.client.stop(); desk.client.stop();
  });
});

it('treats SQL in a name as a name', async () => {
  const name = "'); DROP TABLE clinics; --";
  const { clinic, desk } = await createClinic(call, name);
  expect((await call({ url: '/api/clinic', cookies: desk.cookies })).json().name).toBe(name);
  expect((await call(`/api/board/${clinic.id}`)).json().clinic).toBe(name);
  desk.client.stop();
});

it('needs the same number of queries for one doctor and for many', async () => {
  let queries = 0;
  const counted = await testApp({ ...database.db, query: (sql, params) => { queries++; return database.db.query(sql, params); } }, { pollMs: 60_000 });
  const { clinic, desk } = await createClinic(call);
  const count = async (url: string, cookies = {}) => { queries = 0; await counted.call({ url, cookies }); return queries; };
  const one = await count(`/api/board/${clinic.id}`);
  for (let i = 0; i < 5; i++) await call({ method: 'POST', url: '/api/doctors', cookies: desk.cookies, payload: { doctor: `D${i}`, averageMinutes: 5 } });
  counted.app.stop();
  const fresh = await testApp({ ...database.db, query: (sql, params) => { queries++; return database.db.query(sql, params); } }, { pollMs: 60_000 });
  queries = 0;
  expect((await fresh.call(`/api/board/${clinic.id}`)).json().queues).toHaveLength(6);
  expect(queries).toBeLessThanOrEqual(one);
  fresh.app.stop(); desk.client.stop();
});

describe('sync', () => {
  it('stores a repeated batch once', async () => {
    const { desk } = await createClinic(call);
    const events = [1, 2, 3].map((n) => desk.event({ type: 'issue', token: newId(), lane: 'A', n }));
    await desk.post(events);
    const again = (await desk.post([...events, ...events])).json();
    expect(again.events).toHaveLength(3);
    expect(again.cursor).toBe(3);
  });

  it('a reader that follows the cursor never misses an event while desks write at the same time', async () => {
    const { desk } = await createClinic(call);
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
    const { desk } = await createClinic(call);
    const token = tokenOf(await desk.client.issue());
    await desk.client.next(); await desk.client.sync();
    const restarted = await testApp(database.db);
    expect((await restarted.call(`/api/t/${token}`)).json()).toMatchObject({ label: '1', status: 'serving' });
    restarted.app.stop();
    desk.client.stop();
  });
});

describe('patients', () => {
  it('see their own place and nothing about others', async () => {
    const { desk } = await createClinic(call);
    const tokens = [];
    for (let i = 0; i < 3; i++) tokens.push(tokenOf(await desk.client.issue()));
    await desk.client.next(); await desk.client.sync();
    const view = await patient(tokens[2]!);
    expect(view).toMatchObject({ label: '3', status: 'waiting', nowServing: '1', prediction: { ahead: 2 } });
    expect(JSON.stringify(view)).not.toContain(tokens[0]);
    expect((await call(`/api/t/${newId()}`)).statusCode).toBe(404);
    desk.client.stop();
  });

  it('can say they arrived or cancel, and the desk hears about it', async () => {
    const { desk } = await createClinic(call);
    const [a, b] = [tokenOf(await desk.client.issue()), tokenOf(await desk.client.issue())];
    await desk.client.sync();
    const act = (t: string, action: string) => call({ method: 'POST', url: `/api/t/${t}/action`, payload: { action } });
    expect((await act(a, 'arrive')).json().arrived).toBe(true);
    expect((await act(b, 'leave')).json().status).toBe('left');
    await desk.client.sync();
    const { state } = desk.client.getSnapshot();
    expect(state.queue).toEqual([a]);
    expect(state.tokens.get(a)!.arrivedAt).toBeDefined();
    desk.client.stop();
  });

  it('get live updates, also when the desk talks to a different server', async () => {
    const { desk } = await createClinic(call);
    const token = tokenOf(await desk.client.issue());
    await desk.client.sync();
    const second = await testApp(database.db);
    const here = readStream(server.app, `/api/t/${token}/live`), there = readStream(second.app, `/api/t/${token}/live`);
    await until(() => here.seen.text.includes('"status":"waiting"') && there.seen.text.includes('"status":"waiting"'));
    await desk.client.next(); await desk.client.sync();
    await until(() => here.seen.text.includes('"status":"serving"') && there.seen.text.includes('"status":"serving"'));
    await here.stop(); await there.stop();
    second.app.stop(); desk.client.stop();
  });

  it('get the news when another request on their server read it first', async () => {
    const { clinic, desk } = await createClinic(call);
    // A very slow poll: only the request below can bring the change to the second server.
    const second = await testApp(database.db, { pollMs: 60_000 });
    const tv = readStream(second.app, `/api/board/${clinic.id}/live`);
    await until(() => tv.seen.text.includes('data:'));
    await desk.client.issue();
    await desk.client.sync();
    await second.call(`/api/board/${clinic.id}`);
    await until(() => tv.seen.text.includes('"waiting":1'), 1_000);
    void tv.stop(); second.app.stop(); desk.client.stop();
  });

  it('a stream can end by itself, for hosts that stop long requests', async () => {
    const { clinic } = await createClinic(call);
    const short = await testApp(database.db, { streamSeconds: 0.2 });
    const { seen } = readStream(short.app, `/api/board/${clinic.id}/live`);
    await until(() => seen.ended);
    expect(seen.text).toContain('Dr Test');
    short.app.stop();
  });
});

describe('following a number', () => {
  it('goes from the code on the poster to the live number, for watching only', async () => {
    const { clinic, desk } = await createClinic(call);
    const token = tokenOf(await desk.client.issue());
    await desk.client.issue(); await desk.client.next(); await desk.client.issue(); await desk.client.sync();
    expect(clinic.code).toMatch(/^[A-Z]{5}$/);
    expect((await call(`/api/join/${clinic.code.toLowerCase()}`)).json()).toEqual({ id: clinic.id, name: clinic.name });
    const [queue] = (await call(`/api/board/${clinic.id}`)).json().queues;
    expect(queue).toMatchObject({ id: clinic.queues[0]!.id, waiting: 2 });
    expect(queue.waitMs).toBeGreaterThan(5 * 60_000);

    const follow = (number: string) => call({ method: 'POST', url: '/api/follow', payload: { queue: queue.id, number } });
    const { link } = (await follow(' 2 ')).json();
    const view = await call(`/api/t/${link}`);
    expect(view.json()).toMatchObject({ label: '2', nowServing: '1', own: false });
    expect(view.body).not.toContain(token); // the private links stay private
    expect((await call({ method: 'POST', url: `/api/t/${link}/action`, payload: { action: 'leave' } })).statusCode).toBe(403);
    expect((await follow('99')).statusCode).toBe(404);
    expect((await follow('hello')).statusCode).toBe(404);
    await desk.client.next(); await desk.client.sync();
    expect((await follow('1')).statusCode).toBe(409);
    desk.client.stop();
  });

  it('finds a number of a second desk however it is typed', async () => {
    const { clinic, desk } = await createClinic(call);
    const { code } = (await call({ method: 'POST', url: '/api/pair-codes', cookies: desk.cookies })).json();
    const paired = await call({ method: 'POST', url: '/api/pair', payload: { code, deviceName: 'Two' } });
    const second = remoteDesk(call, paired.json().device, paired.secret!, clinic.queues[0]!.id);
    await second.client.issue(); await second.client.sync();
    for (const number of ['B-1', 'b1', 'b 1']) expect((await call({ method: 'POST', url: '/api/follow', payload: { queue: clinic.queues[0]!.id, number } })).statusCode).toBe(200);
    second.client.stop(); desk.client.stop();
  });
});

describe('several doctors', () => {
  it('each has a separate line, and the board shows all of them', async () => {
    const { desk, clinic } = await createClinic(call);
    const doctor = { doctor: 'Dr Second', averageMinutes: 12 };
    const added = (await call({ method: 'POST', url: '/api/doctors', cookies: desk.cookies, payload: doctor })).json();
    expect(added.queues.map((q: { doctor: string }) => q.doctor)).toEqual(['Dr Test', 'Dr Second']);
    const second = remoteDesk(call, desk.device, desk.cookies.turnwise_desk, added.queues[1].id);
    const mine = tokenOf(await desk.client.issue()), theirs = tokenOf(await second.client.issue());
    await second.client.next();
    await desk.client.sync(); await second.client.sync();
    expect(await patient(mine)).toMatchObject({ label: '1', status: 'waiting', nowServing: null, clinic: { doctor: 'Dr Test' } });
    expect(await patient(theirs)).toMatchObject({ label: '1', status: 'serving', clinic: { doctor: 'Dr Second' } });
    const board = (await call(`/api/board/${clinic.id}`)).json();
    expect(board.queues.map((q: { doctor: string; waiting: number }) => [q.doctor, q.waiting])).toEqual([['Dr Test', 1], ['Dr Second', 0]]);

    const remove = (id: string) => call({ method: 'DELETE', url: `/api/doctors/${id}`, cookies: desk.cookies });
    expect((await remove(added.queues[1].id)).json().queues).toHaveLength(1);
    expect((await remove(added.queues[0].id)).statusCode).toBe(409);
    await second.client.issue(); await second.client.sync();
    expect(second.client.getSnapshot().pending).toBe(0); // work saved offline for a removed doctor is still accepted
    desk.client.stop(); second.client.stop();
  });

  it('a clinic cannot touch the doctors of another clinic', async () => {
    const one = await createClinic(call), two = await createClinic(call);
    const url = `/api/doctors/${one.clinic.queues[0]!.id}`;
    expect((await call({ method: 'PUT', url, cookies: two.desk.cookies, payload: { doctor: 'X', averageMinutes: 5 } })).statusCode).toBe(404);
    expect((await call({ url: `/api/stats/${one.clinic.queues[0]!.id}`, cookies: two.desk.cookies })).statusCode).toBe(404);
  });
});

describe('alerts', () => {
  const subscribe = (token: string, travelMinutes: number) => call({ method: 'POST', url: `/api/t/${token}/alerts`, payload: { subscription, travelMinutes, lang: 'en' } });
  const titles = (token: string) => server.sent.filter((m) => m.url.endsWith(token)).map((m) => m.title);

  it('says leave, then your turn, once each', async () => {
    const { desk } = await createClinic(call);
    for (let i = 0; i < 6; i++) await desk.client.issue();
    const token = tokenOf(await desk.client.issue());
    await desk.client.next(); await desk.client.sync();
    await subscribe(token, 0);
    await pause(100);
    expect(titles(token)).toEqual([]);
    await subscribe(token, 60); // an hour away: already time to go
    await until(() => titles(token).length === 1);
    await desk.client.act({ type: 'call', token }); await desk.client.sync();
    await until(() => titles(token).length === 2);
    await desk.client.issue(); await desk.client.sync();
    await pause(100);
    expect(titles(token)).toEqual(['Time to leave', 'It is your turn']);
    desk.client.stop();
  });

  it('keeps one quiet line current, and stops when asked', async () => {
    const { desk } = await createClinic(call);
    for (let i = 0; i < 6; i++) await desk.client.issue();
    const token = tokenOf(await desk.client.issue());
    await desk.client.next(); await desk.client.sync();
    const messages = () => server.sent.filter((m) => m.url.endsWith(token));
    await call({ method: 'POST', url: `/api/t/${token}/alerts`, payload: { subscription, travelMinutes: 0, lang: 'en', live: true } });
    await until(() => messages().length === 1);
    expect(messages()[0]).toMatchObject({ loud: false, number: '1', tag: token });
    expect(messages()[0]!.title).toMatch(/Now 1 · You 7$/);
    await server.app.tick(); await server.app.tick();
    expect(messages()).toHaveLength(1); // nothing new, nothing sent
    await desk.client.next(); await desk.client.sync();
    await until(() => messages().length === 2);
    expect(messages()[1]!.title).toMatch(/Now 2 · You 7$/);
    await call({ method: 'POST', url: `/api/t/${token}/alerts/quiet` });
    await desk.client.next(); await desk.client.sync();
    await pause(100);
    expect(messages()).toHaveLength(2);
    await desk.client.act({ type: 'call', token }); await desk.client.sync();
    await until(() => messages().length === 3); // the important one still comes, and it rings
    expect(messages()[2]).toMatchObject({ title: 'It is your turn', loud: true, tag: token });
    desk.client.stop();
  });

  it('two servers send a changed line once', async () => {
    const { desk } = await createClinic(call);
    for (let i = 0; i < 6; i++) await desk.client.issue();
    const token = tokenOf(await desk.client.issue());
    await desk.client.sync();
    const second = await testApp(database.db);
    server.phone.reachable = false;
    await call({ method: 'POST', url: `/api/t/${token}/alerts`, payload: { subscription, travelMinutes: 0, lang: 'en', live: true } });
    await pause(100);
    server.phone.reachable = true;
    await Promise.all([server.app.tick(), second.app.tick()]);
    expect([...server.sent, ...second.sent].filter((m) => m.url.endsWith(token))).toHaveLength(1);
    second.app.stop(); desk.client.stop();
  });

  it('tries again after the push service fails', async () => {
    const { desk } = await createClinic(call);
    const token = tokenOf(await desk.client.issue());
    await desk.client.next(); await desk.client.sync();
    server.phone.reachable = false;
    await subscribe(token, 10);
    await pause(100);
    expect(titles(token)).toEqual([]);
    server.phone.reachable = true;
    await desk.client.issue(); await desk.client.sync();
    await until(() => titles(token).length === 1);
    desk.client.stop();
  });

  it('two servers that notice the same alert send it once', async () => {
    const { desk } = await createClinic(call);
    const token = tokenOf(await desk.client.issue());
    await desk.client.sync();
    const second = await testApp(database.db);
    server.phone.reachable = false;
    await subscribe(token, 60);
    await pause(100);
    server.phone.reachable = true;
    await Promise.all([server.app.tick(), second.app.tick()]);
    const all = [...server.sent, ...second.sent].filter((m) => m.url.endsWith(token));
    expect(all.map((m) => m.title)).toEqual(['Time to leave']);
    second.app.stop(); desk.client.stop();
  });

  it('are encrypted so that only the phone can read them', async () => {
    const phone = createECDH('prime256v1');
    phone.generateKeys();
    const auth = randomBytes(16);
    const real = globalThis.fetch;
    let request: { url: string; headers: Record<string, string>; body: Uint8Array } | undefined;
    globalThis.fetch = (async (url: string, init: { headers: Record<string, string>; body: Uint8Array }) => { request = { url, ...init }; return new Response(null, { status: 201 }); }) as never;
    try {
      const { send } = await webPushSender(database.db, 'https://example.com');
      const message = { title: 'अब निकलिए', body: 'x', url: '/t/abc', tag: 't', loud: true, at: 1, number: '7', quiet: '' };
      expect(await send({ endpoint: subscription.endpoint, keys: { p256dh: phone.getPublicKey('base64url'), auth: auth.toString('base64url') } }, message)).toBe(true);
      expect(Buffer.from(request!.body).toString()).not.toContain('/t/abc');
      expect(request!.headers.Authorization).toMatch(/^vapid t=/);
      const plain = ece.decrypt(Buffer.from(request!.body), { version: 'aes128gcm', privateKey: phone, authSecret: auth.toString('base64url') });
      expect(JSON.parse(plain.toString())).toEqual(message);
    } finally {
      globalThis.fetch = real;
    }
  });

  it('only posts to known push services', () => {
    expect(isPushService('https://fcm.googleapis.com/x')).toBe(true);
    for (const bad of ['http://fcm.googleapis.com/x', 'https://localhost/x', 'https://evil.com/fcm.googleapis.com', 'https://fcm.googleapis.com.evil.com/', 'https://fcm.googleapis.com:8080/', 'x']) expect(isPushService(bad)).toBe(false);
  });
});

it('stats compare promises with reality and stay empty without data', async () => {
  const { desk, clinic } = await createClinic(call);
  const stats = async () => (await call({ url: `/api/stats/${clinic.queues[0]!.id}`, cookies: desk.cookies })).json();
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
});

it('two offline desks of one clinic end up equal through the real server', async () => {
  const { desk: a, clinic } = await createClinic(call);
  const { code } = (await call({ method: 'POST', url: '/api/pair-codes', cookies: a.cookies })).json();
  const r = await call({ method: 'POST', url: '/api/pair', payload: { code, deviceName: 'B' } });
  const b = remoteDesk(call, r.json().device, r.secret!, clinic.queues[0]!.id);
  for (let i = 0; i < 5; i++) await a.client.issue();
  await a.client.sync(); await b.client.sync();
  await Promise.all([a.client.next(), b.client.next(), a.client.issue(), b.client.issue()]);
  for (const d of [a, b, a, b]) await d.client.sync();
  const view = (d: typeof a) => { const { state } = d.client.getSnapshot(); return [state.current, ...state.queue].map((t) => state.tokens.get(t!)!.label); };
  expect(view(a)).toEqual(view(b));
  expect([...view(a)].sort()).toEqual(['1', '2', '3', '4', '5', '6', 'B-1']);
  a.client.stop(); b.client.stop();
});

describe('protection', () => {
  it('slows down someone who guesses pairing codes', async () => {
    const guarded = await testApp(database.db, { strictLimit: 3, clientAddress: () => 'guesser' });
    const codes = [];
    for (let i = 0; i < 5; i++) codes.push((await guarded.call({ method: 'POST', url: '/api/pair', payload: { code: '000000', deviceName: 'x' } })).statusCode);
    expect(codes).toEqual([400, 400, 400, 429, 429]);
    guarded.app.stop();
  });

  it('keeps the minute job private', async () => {
    expect((await call({ method: 'POST', url: '/api/tick' })).statusCode).toBe(403);
    await database.db.query(`INSERT INTO settings (key, value) VALUES ('tick', '"secret-value"') ON CONFLICT DO NOTHING`);
    const tick = (secret: string) => server.app.request('/api/tick', { method: 'POST', headers: { 'x-tick-secret': secret } });
    expect((await tick('wrong')).status).toBe(403);
    expect((await tick('secret-value')).status).toBe(200);
  });

  it('answers strange input with 400 and never with a crash', async () => {
    const { desk } = await createClinic(call);
    for (const payload of [null, [], 'x', {}, { session: 5, cursor: 0, events: [] }, { session: desk.session, cursor: -1, events: [] }, { session: desk.session, cursor: 0, events: [null] }, { session: "x'; DROP TABLE events;--", cursor: 0, events: [] }]) {
      expect((await call({ method: 'POST', url: '/api/sync', cookies: desk.cookies, payload })).statusCode).toBe(400);
    }
    const form = await server.app.request('/api/clinics', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'name=x' });
    expect(form.status).toBe(400);
  });

  it('an iPhone opens the token it was added from', async () => {
    expect((await call('/api/t/abcdef123456/manifest.webmanifest')).json().start_url).toBe('/t/abcdef123456');
  });

  it('Vercel sends the same page headers as the Node server', () => {
    const config = JSON.parse(readFileSync(new URL('../../../vercel.json', import.meta.url), 'utf8'));
    const sent = Object.fromEntries(config.headers[0].headers.map((h: { key: string; value: string }) => [h.key, h.value]));
    expect(sent).toEqual(pageHeaders);
  });
});
