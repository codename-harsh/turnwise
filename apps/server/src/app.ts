import { randomBytes, timingSafeEqual } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { HTTPException } from 'hono/http-exception';
import { clinicDay, HLC_PATTERN, parseBody, sessionId, tokenLabel, type QueueEvent } from '@turnwise/core';
import { Alerts, webPushSender, type PushSender } from './alerts.ts';
import { Clinics, type Device, type DoctorInput, type Pairing } from './clinics.ts';
import type { Db } from './db.ts';
import { fail, idParam, oneOf, readJson, text, whole, type Input } from './input.ts';
import { RateLimits } from './limits.ts';
import { Live, type Listener, type LiveSession } from './live.ts';
import { EventLog } from './log.ts';
import { note, reason, route } from './logger.ts';
import { queueStats } from './stats.ts';

export interface AppOptions {
  db: Db;
  /** Where the request came from. It depends on what stands in front of the server. */
  clientAddress: (c: Context) => string;
  secureCookies?: boolean;
  /** One line for each request: route, status and time. */
  logRequests?: boolean;
  contact?: string;
  /** Tests replace the real push service. */
  push?: { publicKey: string; send: PushSender };
  pollMs?: number;
  beatMs?: number;
  /** Hosts that stop a worker after some time get streams that end by themselves before that. */
  streamSeconds?: number;
  /** Lets work go on after the reply has been sent, on hosts that would otherwise stop it. */
  background?: (work: Promise<unknown>) => void;
  strictLimit?: number;
}

export interface App {
  fetch: Hono['fetch'];
  request: Hono['request'];
  hono: Hono<{ Variables: { id: string } }>;
  /** Must run about once a minute: alerts depend on time passing, not only on someone pressing a button. */
  tick(): Promise<void>;
  stop(): void;
}

const COOKIE = 'turnwise_desk';
const YEAR = 365 * 86_400;
const DAY_MS = 86_400_000;
/** A phone that stopped reading would otherwise fill the server's memory. */
const MAX_WAITING_MESSAGES = 30;

export async function createApp(options: AppOptions): Promise<App> {
  const { db } = options;
  const clinics = new Clinics(db);
  const log = new EventLog(db);
  const live = new Live(db, log, clinics, options.pollMs ?? 1_000, options.beatMs ?? 15_000);
  const limits = new RateLimits(db);
  const push = options.push ?? (await webPushSender(db, options.contact ?? 'mailto:admin@example.com'));
  const alerts = new Alerts(db, live, push.send);
  const later = options.background ?? ((work: Promise<unknown>) => void work);
  const background = (work: Promise<unknown>) => later(work.catch((error) => note('error', 'background_failed', { reason: reason(error) })));

  const app = new Hono<{ Variables: { id: string } }>();
  app.use('/api/*', async (c, next) => {
    const started = performance.now();
    c.set('id', randomBytes(4).toString('hex'));
    await next();
    c.header('X-Request-Id', c.get('id'));
    if (options.logRequests && c.req.path !== '/api/health') {
      note('info', 'request', { id: c.get('id'), method: c.req.method, route: route(c.req.path), status: c.res.status, ms: Math.round(performance.now() - started) });
    }
  });
  app.use('/api/*', bodyLimit({ maxSize: 256 * 1024, onError: () => { throw fail(413, 'Too much at once.'); } }));
  app.use('/api/*', async (c, next) => {
    await next();
    c.header('Cache-Control', 'no-store');
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'no-referrer');
  });

  const strict = async (c: Context, name: string, everyone?: number, perAddress = 10): Promise<void> => {
    const max = options.strictLimit ?? perAddress;
    const ok = await limits.allow(name, options.clientAddress(c), max, 60) && (!everyone || await limits.allow(name, 'everyone', Math.max(everyone, max), 60));
    if (!ok) throw fail(429, 'Too many tries. Please wait a minute.');
  };
  const desk = async (c: Context): Promise<Device> => {
    const device = await clinics.authenticate(getCookie(c, COOKIE));
    if (!device) throw fail(401, 'This desk is not connected to a clinic.');
    return device;
  };
  const owner = async (c: Context): Promise<Device> => {
    const device = await desk(c);
    if (device.role !== 'owner') throw fail(403, 'Only the main desk can change this.');
    return device;
  };
  const signIn = (c: Context, { clinic, device, secret }: Pairing) => {
    setCookie(c, COOKIE, secret, { path: '/api', httpOnly: true, sameSite: 'Lax', secure: options.secureCookies ?? false, maxAge: YEAR });
    return { clinic, device };
  };
  const doctorOf = (input: Input): DoctorInput => ({ doctor: text(input, 'doctor', 80), averageMinutes: whole(input, 'averageMinutes', 1, 120) });
  const openLink = async (c: Context): Promise<{ id: string; token: string; own: boolean; session: LiveSession }> => {
    const id = idParam(c, 'link');
    const found = await log.findLink(id);
    const session = found ? await live.get(found.session) : null;
    if (!found || !session?.state.tokens.has(found.token)) throw fail(404, 'This token is not known yet.');
    return { id, token: found.token, own: found.own, session };
  };

  app.get('/api/health', async (c) => { await db.query('SELECT 1'); return c.json({ ok: true }); });

  // Clinic, doctors and desks

  app.post('/api/clinics', async (c) => {
    await strict(c, 'create');
    const input = await readJson(c);
    const created = await clinics.create(text(input, 'name', 80), doctorOf(input), text(input, 'deviceName', 40));
    return c.json({ ...signIn(c, created), recoveryKey: created.recoveryKey });
  });
  app.post('/api/pair', async (c) => {
    // Six digits can be guessed by a patient attacker with many addresses, so there is a limit for everyone together too.
    await strict(c, 'pair', 60);
    const input = await readJson(c);
    const paired = await clinics.pair(text(input, 'code', 40), text(input, 'deviceName', 40));
    if (!paired) throw fail(400, 'That code is wrong or has expired.');
    return c.json(signIn(c, paired));
  });
  app.post('/api/sign-out', async (c) => {
    const device = await clinics.authenticate(getCookie(c, COOKIE));
    if (device) await clinics.removeDevice(device.clinicId, device.id);
    deleteCookie(c, COOKIE, { path: '/api' });
    return c.json({ ok: true });
  });
  app.post('/api/pair-codes', async (c) => { const device = await owner(c); await strict(c, 'code'); return c.json(await clinics.createPairCode(device.clinicId)); });
  app.get('/api/devices', async (c) => c.json(await clinics.devices((await desk(c)).clinicId)));
  app.delete('/api/devices/:id', async (c) => c.json({ removed: await clinics.removeDevice((await owner(c)).clinicId, idParam(c, 'id')) }));
  app.get('/api/clinic', async (c) => c.json(await clinics.get((await desk(c)).clinicId)));
  app.put('/api/clinic', async (c) => {
    const { clinicId } = await owner(c);
    await clinics.rename(clinicId, text(await readJson(c), 'name', 80));
    return c.json(await clinics.get(clinicId));
  });
  app.post('/api/doctors', async (c) => {
    const { clinicId } = await owner(c);
    if (!(await clinics.addDoctor(clinicId, doctorOf(await readJson(c))))) throw fail(409, 'This clinic has as many doctors as one screen can show.');
    return c.json(await clinics.get(clinicId));
  });
  app.put('/api/doctors/:id', async (c) => {
    const { clinicId } = await owner(c);
    if (!(await clinics.updateDoctor(clinicId, idParam(c, 'id'), doctorOf(await readJson(c))))) throw fail(404, 'Doctor not found.');
    return c.json(await clinics.get(clinicId));
  });
  app.delete('/api/doctors/:id', async (c) => {
    const { clinicId } = await owner(c);
    if (!(await clinics.removeDoctor(clinicId, idParam(c, 'id')))) throw fail(409, 'A clinic needs at least one doctor.');
    return c.json(await clinics.get(clinicId));
  });
  app.get('/api/stats/:queue', async (c) => {
    const { clinicId } = await desk(c);
    const queue = (await clinics.get(clinicId))!.queues.find((q) => q.id === c.req.param('queue'));
    if (!queue) throw fail(404, 'Doctor not found.');
    return c.json(await queueStats(db, log, queue.id, queue.averageMinutes));
  });

  // Queue sync

  app.post('/api/sync', async (c) => {
    const device = await desk(c);
    const input = await readJson(c);
    const now = Date.now();
    const name = text(input, 'session', 60);
    const cursor = whole(input, 'cursor', 0, 10_000_000);
    if (!Array.isArray(input.events) || input.events.length > 500) throw fail(400, 'Please check "events".');
    const events = input.events.map((e) => readEvent(e, device.id, now));
    const [queue, day] = name.split(':') as [string, string | undefined];
    const clinic = (await clinics.get(device.clinicId))!;
    // A desk that was offline may still hold events for a doctor who has been removed since. They belong in the log.
    const owned = clinic.queues.some((q) => q.id === queue)
      || (await db.query('SELECT 1 FROM queues WHERE id = $1 AND clinic_id = $2', [queue, device.clinicId])).length > 0;
    if (!owned || !isRecentDay(day ?? '', now)) throw fail(400, 'Unknown session.');
    const result = await live.write(name, events, cursor, true);
    if (result.added > 0) background(alerts.run());
    return c.json({ events: result.events, cursor: result.cursor, serverTime: Date.now(), history: result.session.history, clinic });
  });

  // Patients

  // A phone in the waiting room finds the clinic by its short code. One mobile network can put many patients behind one address.
  app.get('/api/join/:code', async (c) => {
    await strict(c, 'join', 600, 60);
    const clinic = await clinics.findByCode(idParam(c, 'code', /^[A-Za-z]{5}$/));
    if (!clinic) throw fail(404, 'No clinic has this code.');
    return c.json({ id: clinic.id, name: clinic.name });
  });
  app.post('/api/follow', async (c) => {
    await strict(c, 'follow', 600, 60);
    const input = await readJson(c);
    const queue = text(input, 'queue', 60);
    const label = readLabel(text(input, 'number', 8));
    const session = await live.get(sessionId(queue, clinicDay(Date.now())));
    const token = session && [...session.state.tokens.values()].find((t) => t.label === label);
    if (!token) throw fail(404, 'This number has not been given out today.');
    if (token.status === 'done' || token.status === 'left') throw fail(409, 'This number is already finished.');
    return c.json({ link: await log.follow(token.id) });
  });

  app.get('/api/t/:link', async (c) => { const { session, token, own } = await openLink(c); return c.json(live.patient(session, token, own)); });
  app.post('/api/t/:link/action', async (c) => {
    await strict(c, 'action', undefined, 60);
    const type = oneOf(await readJson(c), 'action', ['arrive', 'leave'] as const);
    const { session, token, own } = await openLink(c);
    if (!own) throw fail(403, 'Only the link from the reception desk can do this.');
    if (session.day !== clinicDay(Date.now())) throw fail(409, 'This token is from another day.');
    return c.json(live.patient(await live.act(session.id, { type, token }), token));
  });
  app.post('/api/t/:link/alerts', async (c) => {
    await strict(c, 'alerts', undefined, 60);
    const input = await readJson(c);
    const travelMinutes = whole(input, 'travelMinutes', 0, 240);
    const lang = oneOf(input, 'lang', ['hi', 'en'] as const);
    const subscription = (input.subscription ?? {}) as Input;
    const keys = (subscription.keys ?? {}) as Input;
    const endpoint = text(subscription, 'endpoint', 1_000);
    if (!isPushService(endpoint)) throw fail(400, 'Unsupported push service.');
    const { id, session, token } = await openLink(c);
    await alerts.subscribe({ link: id, token, session: session.id, live: input.live === true, travelMinutes, lang, subscription: { endpoint, keys: { p256dh: text(keys, 'p256dh', 200), auth: text(keys, 'auth', 100) } } });
    background(alerts.run());
    return c.json({ ok: true });
  });
  app.delete('/api/t/:link/alerts', async (c) => { await alerts.unsubscribe(idParam(c, 'link')); return c.json({ ok: true }); });
  // The button on the notification: no more live line, but still "leave now" and "your turn".
  app.post('/api/t/:link/alerts/quiet', async (c) => { await alerts.quiet(idParam(c, 'link')); return c.json({ ok: true }); });
  // An iPhone sends alerts only to pages on its Home Screen, and opens them at start_url. That must be this token.
  app.get('/api/t/:link/manifest.webmanifest', (c) => {
    const link = idParam(c, 'link');
    return c.body(JSON.stringify({
      name: 'Turnwise token', short_name: 'My token', start_url: `/t/${link}`, scope: '/', display: 'standalone', background_color: '#0a0c0b', theme_color: '#0a0c0b',
      icons: [{ src: '/icon-192.png', sizes: '192x192', type: 'image/png' }, { src: '/icon-512.png', sizes: '512x512', type: 'image/png' }],
    }), 200, { 'Content-Type': 'application/manifest+json' });
  });
  app.get('/api/push-key', (c) => c.json({ key: push.publicKey }));

  // Live updates over server-sent events: one-way, plain HTTP, and the browser reconnects by itself.

  const stream = (listener: Omit<Listener, 'send'>): Response => {
    const encoder = new TextEncoder();
    let close = (): void => {};
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        let open = true;
        let stop = (): void => {};
        const timer = options.streamSeconds ? setTimeout(() => close(), options.streamSeconds * 1_000) : undefined;
        close = () => {
          if (!open) return;
          open = false;
          clearTimeout(timer);
          stop();
          try { controller.close(); } catch { /* the reader has already gone */ }
        };
        controller.enqueue(encoder.encode('retry: 1000\n\n'));
        stop = live.listen({
          ...listener,
          send: (data) => {
            if (!open) return;
            if ((controller.desiredSize ?? 0) < -MAX_WAITING_MESSAGES) return close();
            controller.enqueue(encoder.encode(`data: ${data}\n\n`));
          },
        });
      },
      cancel: () => close(),
    });
    return new Response(body, { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' } });
  };
  app.get('/api/t/:link/live', async (c) => {
    const { token, own, session: { id } } = await openLink(c);
    return stream({ sessions: [id], render: () => { const s = live.peek(id); return s ? JSON.stringify(live.patient(s, token, own)) : null; } });
  });
  app.get('/api/live', async (c) => {
    const { clinicId } = await desk(c);
    // Desks only learn that something changed, and then sync. There is one path for their data.
    return stream({ sessions: (await live.boardSessions(clinicId))!, render: () => '{"changed":true}' });
  });
  const boardIds = async (c: Context): Promise<string[]> => {
    const ids = await live.boardSessions(idParam(c, 'clinic'));
    if (!ids) throw fail(404, 'Clinic not found.');
    return ids;
  };
  app.get('/api/board/:clinic', async (c) => c.json(live.board(await boardIds(c))));
  app.get('/api/board/:clinic/live', async (c) => {
    const sessions = await boardIds(c);
    return stream({ sessions, render: () => JSON.stringify(live.board(sessions)) });
  });

  // Called every minute by the database's scheduler where no server is always awake.
  const tick = async (): Promise<void> => { await alerts.run(); await limits.clean(); live.forgetIdle(); };
  app.post('/api/tick', async (c) => {
    const [row] = await db.query<{ value: string }>(`SELECT value #>> '{}' AS value FROM settings WHERE key = 'tick'`);
    if (!row || !sameSecret(c.req.header('x-tick-secret') ?? '', row.value)) throw fail(403, 'Not allowed.');
    await tick();
    return c.json({ ok: true });
  });

  app.all('/api/*', () => { throw fail(404, 'Not found.'); });
  app.onError((error, c) => {
    if (error instanceof HTTPException) return c.json({ message: error.message }, error.status);
    const id = c.get('id');
    note('error', 'request_failed', { id, method: c.req.method, route: route(c.req.path), reason: reason(error), stack: error.stack });
    return c.json({ message: `Something went wrong on our side. Code ${id}.` }, 500);
  });

  return { hono: app, fetch: app.fetch, request: app.request, tick, stop: () => live.stop() };
}

function readEvent(value: unknown, device: string, now: number): QueueEvent {
  const e = value as Partial<QueueEvent> | null;
  const body = parseBody(e?.body);
  const ok = e && body && typeof e.id === 'string' && /^[\w-]{6,64}$/.test(e.id) && e.device === device
    && typeof e.hlc === 'string' && HLC_PATTERN.test(e.hlc) && e.hlc.endsWith(`.${device}`) && Number(e.hlc.slice(0, 15)) < now + DAY_MS
    && typeof e.at === 'number' && Number.isFinite(e.at) && e.at > 0;
  if (!ok) throw fail(400, 'Invalid event.');
  // A desk with a fast clock must not report a consultation that ends in the future.
  return { id: e.id!, device, hlc: e.hlc!, at: Math.min(Math.round(e.at!), now), body };
}

/** People type what they see on the slip in many ways: 18, b-3, B3. */
function readLabel(typed: string): string {
  const [, lane = '', n] = /^([A-Z]{0,2})[\s-]*(\d{1,4})$/.exec(typed.toUpperCase()) ?? [];
  return n ? tokenLabel(lane || 'A', Number(n)) : '';
}

/** A desk may come back after days offline, but it cannot write to any date it likes. */
function isRecentDay(day: string, now: number): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && day <= clinicDay(now + 3_600_000) && day >= clinicDay(now - 7 * DAY_MS);
}

/** The server posts to this address, so accepting any URL would let strangers reach internal services. */
const PUSH_HOSTS = ['fcm.googleapis.com', 'updates.push.services.mozilla.com', 'web.push.apple.com', '.push.apple.com', '.notify.windows.com'];
export function isPushService(endpoint: string): boolean {
  try {
    const url = new URL(endpoint);
    return url.protocol === 'https:' && url.port === '' && PUSH_HOSTS.some((h) => (h.startsWith('.') ? url.hostname.endsWith(h) : url.hostname === h));
  } catch {
    return false;
  }
}

function sameSecret(given: string, real: string): boolean {
  const a = new TextEncoder().encode(given), b = new TextEncoder().encode(real);
  return a.length === b.length && timingSafeEqual(a, b);
}

