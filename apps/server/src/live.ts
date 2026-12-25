import {
  buildQueue, clinicDay, HybridClock, newId, patientView, predict, queueBoard, sessionId,
  type BoardView, type EventBody, type PatientView, type Prediction, type QueueEvent, type QueueState,
} from '@turnwise/core';
import type { Clinics } from './clinics.ts';
import type { Db } from './db.ts';
import type { EventLog } from './log.ts';

export interface LiveSession {
  id: string;
  day: string;
  clinicId: string;
  queueId: string;
  clinic: { name: string; code: string; doctor: string };
  averageMinutes: number;
  history: number[];
  events: Map<string, QueueEvent>;
  /** Position in the log up to which `events` is complete. */
  seq: number;
  state: QueueState;
  predictions: Map<string, Prediction>;
  deskSeenAt: number | null;
  usedAt: number;
}

interface Head { doctor: string; average_minutes: number; clinic_id: string; name: string; join_code: string; last_seq: number | null; desk_seen_at: Date | string | null }
export interface Listener { sessions: string[]; render: () => string | null; send: (data: string) => void }

const COALESCE_MS = 60;
const IDLE_MS = 15 * 60_000;
const NEAR = 5;

/**
 * Today's queues, and everyone who is watching them.
 *
 * The database is the truth. This class only remembers what it has already read, and before
 * every use it asks for anything newer. So any number of servers can run side by side.
 */
export class Live {
  private readonly cache = new Map<string, LiveSession>();
  private readonly watchers = new Map<string, Set<Listener>>();
  private readonly pending = new Set<string>();
  private readonly clock = new HybridClock('server');
  private timer: ReturnType<typeof setTimeout> | undefined;
  private beats = 0;
  private stopped = false;

  /** `pollMs` is how fast a change made through another server is noticed. */
  constructor(private readonly db: Db, private readonly log: EventLog, private readonly clinics: Clinics, private readonly pollMs: number, private readonly beatMs: number) {}

  async get(id: string): Promise<LiveSession | null> {
    const [queue, day] = id.split(':') as [string, string];
    const [head] = await this.db.query<Head>(
      `SELECT q.doctor, q.average_minutes, q.clinic_id, c.name, c.join_code, s.last_seq, s.desk_seen_at
       FROM queues q JOIN clinics c ON c.id = q.clinic_id LEFT JOIN sessions s ON s.id = $1 WHERE q.id = $2`, [id, queue]);
    if (!head) return null;
    let session = this.cache.get(id);
    if (!session) {
      const history = await this.log.history(queue, day);
      session = this.cache.get(id) ?? {
        id, day, queueId: queue, clinicId: head.clinic_id, clinic: { name: head.name, code: head.join_code, doctor: head.doctor }, averageMinutes: head.average_minutes,
        history, events: new Map(), seq: 0, state: buildQueue([]), predictions: new Map(), deskSeenAt: null, usedAt: 0,
      };
      this.cache.set(id, session);
    }
    session.clinic = { name: head.name, code: head.join_code, doctor: head.doctor };
    session.averageMinutes = head.average_minutes;
    session.deskSeenAt = head.desk_seen_at === null ? null : new Date(head.desk_seen_at).getTime();
    session.usedAt = Date.now();
    if ((head.last_seq ?? 0) > session.seq) {
      const newer = await this.log.after(id, session.seq);
      for (const e of newer.events) { session.events.set(e.id, e); this.clock.observe(e.hlc); }
      session.seq = Math.max(session.seq, newer.seq);
      session.state = buildQueue(session.events.values());
      // Whoever reads the news first tells everyone. Leaving it to the poll would lose it: by then nothing looks new.
      this.changed(id);
    }
    this.refresh(session);
    return session;
  }

  private refresh(session: LiveSession): void {
    session.predictions = predict(session.state, { now: Date.now(), history: session.history, averageMinutes: session.averageMinutes });
  }

  /** Everything that changes a queue goes through here, whether it came from a desk or a patient. */
  async write(id: string, incoming: QueueEvent[], cursor: number, fromDesk: boolean) {
    const result = await this.log.sync(id, incoming, cursor, fromDesk);
    const session = (await this.get(id))!;
    if (result.added > 0) await this.remember(session);
    return { ...result, session };
  }

  /** An event made by the server for a patient, such as "I have arrived". */
  async act(id: string, body: EventBody): Promise<LiveSession> {
    const at = Date.now();
    return (await this.write(id, [{ id: newId(16), device: 'server', hlc: this.clock.tick(at), at, body }], 0, false)).session;
  }

  /** Saves the first promise made to each token, and the first one made when it was near. */
  private async remember(session: LiveSession): Promise<void> {
    if (session.predictions.size === 0) return;
    const rows = [...session.predictions].flatMap(([token, p]) =>
      (p.ahead <= NEAR ? ['first', 'near'] : ['first']).map((kind) => ({ token, kind, ahead: p.ahead, early: Math.round(p.early), likely: Math.round(p.likely), late: Math.round(p.late) })));
    await this.db.query(
      `INSERT INTO predictions (token_id, session_id, kind, made_at, ahead, early, likely, late)
       SELECT r.token, $1, r.kind, $2, r.ahead, r.early, r.likely, r.late
       FROM jsonb_to_recordset($3::jsonb) AS r(token text, kind text, ahead int, early bigint, likely bigint, late bigint)
       ON CONFLICT DO NOTHING`, [session.id, Date.now(), JSON.stringify(rows)]);
  }

  patient(session: LiveSession, token: string, own = true): PatientView | null {
    const { name, doctor } = session.clinic;
    const view = patientView(session.state, session.predictions, token, { name, doctor }, session.deskSeenAt, Date.now());
    return view && { ...view, own };
  }

  async boardSessions(clinicId: string): Promise<string[] | null> {
    const clinic = await this.clinics.get(clinicId);
    if (!clinic) return null;
    const ids = clinic.queues.map((q) => sessionId(q.id, clinicDay(Date.now())));
    await Promise.all(ids.map((id) => this.get(id)));
    return ids;
  }

  board(ids: string[]): BoardView {
    const sessions = ids.flatMap((id) => this.cache.get(id) ?? []);
    const now = Date.now();
    return {
      clinic: sessions[0]?.clinic.name ?? '', code: sessions[0]?.clinic.code ?? '', serverTime: now,
      queues: sessions.map((s) => queueBoard(s.state, { id: s.queueId, doctor: s.clinic.doctor }, { now, history: s.history, averageMinutes: s.averageMinutes })),
    };
  }

  peek = (id: string): LiveSession | undefined => this.cache.get(id);

  listen(listener: Listener): () => void {
    for (const id of listener.sessions) this.watchers.set(id, (this.watchers.get(id) ?? new Set()).add(listener));
    const now = listener.render();
    if (now) listener.send(now);
    this.schedule();
    return () => {
      for (const id of listener.sessions) {
        const group = this.watchers.get(id);
        group?.delete(listener);
        if (group?.size === 0) this.watchers.delete(id);
      }
    };
  }

  /** Several presses within a moment become one update. */
  private changed(id: string): void {
    if (this.pending.size === 0) setTimeout(() => { const ids = [...this.pending]; this.pending.clear(); this.broadcast(ids); }, COALESCE_MS);
    this.pending.add(id);
  }

  private broadcast(ids: string[]): void {
    const audience = new Set(ids.flatMap((id) => [...(this.watchers.get(id) ?? [])]));
    for (const { render, send } of audience) {
      const data = render();
      if (data) send(data);
    }
  }

  private schedule(): void {
    if (this.timer || this.stopped || this.watchers.size === 0) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.poll().catch((error) => console.error('could not check for changes', (error as Error).message)).finally(() => this.schedule());
    }, this.pollMs);
  }

  private async poll(): Promise<void> {
    const ids = [...this.watchers.keys()];
    // Times drift even when nobody presses anything, so now and then everyone gets a fresh view.
    if (++this.beats * this.pollMs >= this.beatMs) {
      this.beats = 0;
      await Promise.all(ids.map((id) => this.get(id)));
      return this.broadcast(ids);
    }
    const heads = await this.db.query<{ id: string; last_seq: number }>('SELECT id, last_seq FROM sessions WHERE id = ANY($1::text[])', [ids]);
    const behind = heads.filter((h) => h.last_seq > (this.cache.get(h.id)?.seq ?? 0)).map((h) => h.id);
    await Promise.all(behind.map((id) => this.get(id)));
  }

  forgetIdle(): void {
    for (const [id, s] of this.cache) if (!this.watchers.has(id) && Date.now() - s.usedAt > IDLE_MS) this.cache.delete(id);
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
  }
}
