import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import staticFiles from '@fastify/static';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { clinicDay, HLC_PATTERN, parseBody, sessionId, type ClinicInfo, type QueueEvent } from '@turnwise/core';
import { Alerts, webPushSender, type PushSender } from './alerts.ts';
import { Clinics, type Device, type Pairing } from './clinics.ts';
import type { Db } from './db.ts';
import { Live, type LiveSession } from './live.ts';
import { EventLog } from './log.ts';
import { clinicStats } from './stats.ts';

export interface AppOptions {
  db: Db;
  webRoot?: string;
  secureCookies?: boolean;
  trustProxy?: boolean;
  contact?: string;
  logger?: boolean;
  /** Tests replace the real push service. */
  push?: { publicKey: string; send: PushSender };
  tickMs?: number;
  strictLimit?: number;
  requestsPerMinute?: number;
}

const COOKIE = 'turnwise_desk';
const YEAR = 365 * 86_400;
const DAY_MS = 86_400_000;
const MAX_BUFFERED = 64 * 1024;

const text = (max: number) => ({ type: 'string', minLength: 1, maxLength: max, pattern: '\\S' });
const id = { type: 'string', pattern: '^[\\w-]{6,64}$' };
const body = (properties: object, required = Object.keys(properties)) => ({ body: { type: 'object', additionalProperties: false, required, properties } });
const params = (properties: object) => ({ params: { type: 'object', properties } });
const clinicFields = { name: text(80), doctor: text(80), averageMinutes: { type: 'integer', minimum: 1, maximum: 120 } };

export async function createApp(options: AppOptions): Promise<FastifyInstance> {
  const { db } = options;
  const app = Fastify({
    trustProxy: options.trustProxy ?? false,
    bodyLimit: 256 * 1024,
    forceCloseConnections: true, // live streams never end by themselves
    logger: options.logger ? { serializers: { req: (r) => ({ method: r.method, url: maskLinks(r.url) }) } } : false,
  });
  const clinics = new Clinics(db);
  const log = new EventLog(db);
  const live = new Live(db, log, clinics);
  const push = options.push ?? (await webPushSender(db, options.contact ?? 'mailto:admin@example.com'));
  const alerts = new Alerts(db, live, push.send);
  const report = (error: unknown): void => app.log.error(error);
  live.onChange = () => void alerts.run().catch(report);

  await app.register(cookie);
  // One clinic's patients often share a single Wi-Fi address, so the general limit is generous.
  await app.register(rateLimit, { max: options.requestsPerMinute ?? 1_200, timeWindow: '1 minute' });
  const strict = { rateLimit: { max: options.strictLimit ?? 10, timeWindow: '1 minute' } };

  app.addHook('onSend', async (_request, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    // A patient's address is their key, so it must not leak to other sites.
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('Content-Security-Policy',
      "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  });

  const fail = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
  const requireDesk = async (request: FastifyRequest): Promise<Device> => {
    const device = await clinics.authenticate(request.cookies[COOKIE]);
    if (!device) throw fail(401, 'This desk is not connected to a clinic.');
    return device;
  };
  const sessionOfToken = async (token: string): Promise<LiveSession> => {
    const found = await log.sessionOf(token);
    const session = found ? await live.get(found) : null;
    if (!session?.state.tokens.has(token)) throw fail(404, 'This token is not known yet.');
    return session;
  };
  const signIn = (reply: FastifyReply, { clinic, device, secret }: Pairing) => {
    reply.setCookie(COOKIE, secret, { path: '/api', httpOnly: true, sameSite: 'lax', secure: options.secureCookies ?? false, maxAge: YEAR });
    return { clinic, device };
  };

  app.get('/healthz', async () => { await db.query('SELECT 1'); return { ok: true }; });

  // Clinic and desks

  app.post<{ Body: Omit<ClinicInfo, 'id'> & { deviceName: string } }>('/api/clinics',
    { config: strict, schema: body({ ...clinicFields, deviceName: text(40) }) }, async (request, reply) => {
      const { deviceName, ...clinic } = request.body;
      const created = await clinics.create(clinic, deviceName);
      return { ...signIn(reply, created), recoveryKey: created.recoveryKey };
    });

  app.post<{ Body: { code: string; deviceName: string } }>('/api/pair',
    { config: strict, schema: body({ code: text(40), deviceName: text(40) }) }, async (request, reply) => {
      const paired = await clinics.pair(request.body.code, request.body.deviceName);
      if (!paired) throw fail(400, 'That code is wrong or has expired.');
      return signIn(reply, paired);
    });

  app.post('/api/pair-codes', { config: strict }, async (request) => clinics.createPairCode((await requireDesk(request)).clinicId));
  app.get('/api/devices', async (request) => clinics.devices((await requireDesk(request)).clinicId));
  app.delete<{ Params: { id: string } }>('/api/devices/:id', { schema: params({ id }) }, async (request, reply) => {
    const device = await requireDesk(request);
    return { removed: await clinics.removeDevice(device.clinicId, request.params.id) };
  });
  app.put<{ Body: Omit<ClinicInfo, 'id'> }>('/api/clinic', { schema: body(clinicFields) }, async (request, reply) => {
    const device = await requireDesk(request);
    const clinic = await clinics.update(device.clinicId, request.body);
    const session = await live.get(sessionId(clinic.id, clinicDay(Date.now())));
    if (session) { session.clinic = clinic; live.refresh(session); }
    return clinic;
  });
  app.get('/api/stats', async (request, reply) => {
    const device = await requireDesk(request);
    return clinicStats(db, log, device.clinicId, (await clinics.get(device.clinicId))!.averageMinutes);
  });

  // Queue sync

  app.post<{ Body: { session: string; cursor: number; events: unknown[] } }>('/api/sync', {
    schema: body({ session: { type: 'string', maxLength: 40 }, cursor: { type: 'integer', minimum: 0 }, events: { type: 'array', maxItems: 500 } }),
  }, async (request, reply) => {
    const device = await requireDesk(request);
    const now = Date.now();
    const { session: name, cursor } = request.body;
    const day = name.slice(device.clinicId.length + 1);
    if (name !== sessionId(device.clinicId, day) || !isRecentDay(day, now)) throw fail(400, 'Unknown session.');
    const events = request.body.events.map((e) => readEvent(e, device.id, now));
    const session = await live.get(name);
    if (!session) throw fail(404, 'Clinic not found.');
    session.deskSeenAt = now;
    const result = await live.write(session, events, cursor);
    return { events: result.events, cursor: result.cursor, serverTime: Date.now(), history: session.history };
  });

  // Patients

  app.get<{ Params: { token: string } }>('/api/t/:token', { schema: params({ token: id }) }, async (request) => {
    const session = await sessionOfToken(request.params.token);
    live.refresh(session);
    return live.patient(session, request.params.token);
  });
  app.post<{ Params: { token: string }; Body: { action: 'arrive' | 'leave' } }>('/api/t/:token/action',
    { schema: { ...params({ token: id }), ...body({ action: { enum: ['arrive', 'leave'] } }) } }, async (request) => {
      const session = await sessionOfToken(request.params.token);
      if (session.day !== clinicDay(Date.now())) throw fail(409, 'This token is from another day.');
      await live.act(session, { type: request.body.action, token: request.params.token });
      return live.patient(session, request.params.token);
    });
  app.post<{ Params: { token: string }; Body: { subscription: { endpoint: string; keys: { p256dh: string; auth: string } }; travelMinutes: number; lang: 'hi' | 'en' } }>('/api/t/:token/alerts', {
    schema: {
      ...params({ token: id }),
      ...body({
        subscription: {
          type: 'object', required: ['endpoint', 'keys'],
          properties: {
            endpoint: { type: 'string', maxLength: 1_000 },
            keys: { type: 'object', additionalProperties: false, required: ['p256dh', 'auth'], properties: { p256dh: text(200), auth: text(100) } },
          },
        },
        travelMinutes: { type: 'integer', minimum: 0, maximum: 240 }, lang: { enum: ['hi', 'en'] },
      }),
    },
  }, async (request) => {
    const { subscription, travelMinutes, lang } = request.body;
    if (!isPushService(subscription.endpoint)) throw fail(400, 'Unsupported push service.');
    const session = await sessionOfToken(request.params.token);
    await alerts.subscribe(request.params.token, session.id, { endpoint: subscription.endpoint, keys: subscription.keys }, travelMinutes, lang);
    void alerts.run().catch(report);
    return { ok: true };
  });
  app.get('/api/push-key', async () => ({ key: push.publicKey }));

  // Live updates over server-sent events: one-way, plain HTTP, and the browser reconnects by itself.

  const stream = (request: FastifyRequest, reply: FastifyReply, session: LiveSession, audience: Parameters<Live['listen']>[1]['audience']): void => {
    reply.hijack();
    reply.raw.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no', 'Referrer-Policy': 'no-referrer' });
    const stop = live.listen(session, {
      audience,
      send: (data) => {
        // A phone that stopped reading would otherwise fill the server's memory.
        if (reply.raw.writableLength > MAX_BUFFERED) reply.raw.destroy();
        else reply.raw.write(`data: ${data}\n\n`);
      },
    });
    reply.raw.on('close', stop);
    reply.raw.on('error', stop);
    request.raw.socket.setNoDelay(true);
  };
  app.get<{ Params: { token: string } }>('/api/t/:token/live', { schema: params({ token: id }) }, async (request, reply) =>
    stream(request, reply, await sessionOfToken(request.params.token), { kind: 'patient', token: request.params.token }));
  app.get('/api/live', async (request, reply) => {
    const device = await requireDesk(request);
    stream(request, reply, (await live.get(sessionId(device.clinicId, clinicDay(Date.now()))))!, { kind: 'desk' });
  });
  app.get<{ Params: { clinic: string } }>('/api/board/:clinic/live', { schema: params({ clinic: id }) }, async (request, reply) => {
    const session = await live.get(sessionId(request.params.clinic, clinicDay(Date.now())));
    if (!session) throw fail(404, 'Clinic not found.');
    stream(request, reply, session, { kind: 'board' });
  });

  if (options.webRoot) {
    await app.register(staticFiles, {
      root: options.webRoot, wildcard: true,
      setHeaders: (reply, path) => { reply.header('Cache-Control', path.includes('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache'); },
    });
    app.setNotFoundHandler((request, reply) => {
      // Every page address is handled in the browser. A missing file, with an extension, stays a 404.
      const [path] = request.url.split('?') as [string];
      if (request.method === 'GET' && !path.startsWith('/api/') && !/\.\w+$/.test(path)) return reply.sendFile('index.html');
      return reply.code(404).send({ message: 'Not found.' });
    });
  }

  app.setErrorHandler((error: Error & { statusCode?: number }, _request, reply) => {
    const status = error.statusCode ?? 500;
    if (status >= 500) report(error);
    return reply.code(status).send({ message: status >= 500 ? 'Something went wrong on our side.' : error.message });
  });

  const timer = setInterval(() => void live.tick().then(() => alerts.run()).catch(report), options.tickMs ?? 15_000);
  app.addHook('onClose', async () => { clearInterval(timer); live.stop(); });
  return app;
}

function readEvent(value: unknown, device: string, now: number): QueueEvent {
  const e = value as Partial<QueueEvent> | null;
  const eventBody = parseBody(e?.body);
  const ok = e && eventBody && typeof e.id === 'string' && /^[\w-]{6,64}$/.test(e.id) && e.device === device
    && typeof e.hlc === 'string' && HLC_PATTERN.test(e.hlc) && e.hlc.endsWith(`.${device}`) && Number(e.hlc.slice(0, 15)) < now + DAY_MS
    && typeof e.at === 'number' && Number.isFinite(e.at);
  if (!ok) throw Object.assign(new Error('Invalid event.'), { statusCode: 400 });
  // A desk with a fast clock must not report a consultation that ends in the future.
  return { id: e.id!, device, hlc: e.hlc!, at: Math.min(Math.round(e.at!), now), body: eventBody };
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

/** Patient links are secrets and do not belong in log files. */
const maskLinks = (url: string): string => url.replace(/(\/t\/)[\w-]+/, '$1***');
