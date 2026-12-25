import {
  boardView, buildQueue, HybridClock, newId, patientView, predict,
  type BoardView, type ClinicInfo, type EventBody, type PatientView, type Prediction, type QueueEvent, type QueueState,
} from '@turnwise/core';
import type { Clinics } from './clinics.ts';
import type { Db } from './db.ts';
import type { EventLog } from './log.ts';

export interface LiveSession {
  id: string;
  day: string;
  clinic: ClinicInfo;
  history: number[];
  events: QueueEvent[];
  state: QueueState;
  predictions: Map<string, Prediction>;
  deskSeenAt: number | null;
  usedAt: number;
}

type Audience = { kind: 'desk' } | { kind: 'board' } | { kind: 'patient'; token: string };
interface Listener { audience: Audience; send: (data: string) => void }

const COALESCE_MS = 80;
const IDLE_MS = 15 * 60_000;
const NEAR = 5;

/** Keeps today's queues in memory and tells every open screen when one changes. */
export class Live {
  private readonly sessions = new Map<string, Promise<LiveSession | null>>();
  private readonly listeners = new Map<string, Set<Listener>>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly clock = new HybridClock('server');
  onChange: () => void = () => {};

  constructor(private readonly db: Db, private readonly log: EventLog, private readonly clinics: Clinics) {}

  get(id: string): Promise<LiveSession | null> {
    let loading = this.sessions.get(id);
    if (!loading) {
      loading = this.load(id);
      this.sessions.set(id, loading);
      loading.catch(() => this.sessions.delete(id));
    }
    return loading;
  }

  private async load(id: string): Promise<LiveSession | null> {
    const [clinicId, day] = id.split(':') as [string, string];
    const clinic = await this.clinics.get(clinicId);
    if (!clinic) return null;
    const [events, history] = await Promise.all([this.log.read(id), this.log.history(clinicId, day)]);
    const session: LiveSession = {
      id, day, clinic, history, events, state: buildQueue(events), predictions: new Map(), deskSeenAt: null, usedAt: Date.now(),
    };
    for (const e of events) this.clock.observe(e.hlc);
    this.refresh(session);
    return session;
  }

  refresh(session: LiveSession, now = Date.now()): void {
    session.predictions = predict(session.state, { now, history: session.history, averageMinutes: session.clinic.averageMinutes });
  }

  /** Everything that changes a queue goes through here, whether it came from a desk or a patient. */
  async write(session: LiveSession, incoming: QueueEvent[], cursor: number) {
    const result = await this.log.sync(session.id, session.clinic.id, session.day, incoming, cursor);
    session.usedAt = Date.now();
    if (result.added.length > 0) {
      const have = new Set(session.events.map((e) => e.id));
      for (const e of result.added) {
        this.clock.observe(e.hlc);
        if (!have.has(e.id)) session.events.push(e);
      }
      session.state = buildQueue(session.events);
      this.refresh(session);
      await this.remember(session);
      this.changed(session);
    }
    return result;
  }

  /** An event made by the server for a patient, such as "I have arrived". */
  async act(session: LiveSession, body: EventBody): Promise<void> {
    const at = Date.now();
    await this.write(session, [{ id: newId(16), device: 'server', hlc: this.clock.tick(at), at, body }], 0);
  }

  /** Saves the first promise made to each token, and the first one made when it was near. */
  private async remember(session: LiveSession): Promise<void> {
    if (session.predictions.size === 0) return;
    const now = Date.now();
    const rows = [...session.predictions].flatMap(([token, p]) =>
      (p.ahead <= NEAR ? ['first', 'near'] : ['first']).map((kind) => ({ token, kind, ahead: p.ahead, early: Math.round(p.early), likely: Math.round(p.likely), late: Math.round(p.late) })));
    await this.db.query(
      `INSERT INTO predictions (token_id, session_id, kind, made_at, ahead, early, likely, late)
       SELECT r.token, $1, r.kind, $2, r.ahead, r.early, r.likely, r.late
       FROM jsonb_to_recordset($3::jsonb) AS r(token text, kind text, ahead int, early bigint, likely bigint, late bigint)
       ON CONFLICT DO NOTHING`, [session.id, now, JSON.stringify(rows)]);
  }

  patient(session: LiveSession, token: string, now = Date.now()): PatientView | null {
    return patientView(session.state, session.predictions, token, session.clinic, session.deskSeenAt, now);
  }

  board(session: LiveSession, now = Date.now()): BoardView {
    return boardView(session.state, session.clinic, now);
  }

  listen(session: LiveSession, listener: Listener): () => void {
    const group = this.listeners.get(session.id) ?? new Set();
    this.listeners.set(session.id, group);
    group.add(listener);
    listener.send(this.render(session, listener.audience));
    return () => {
      group.delete(listener);
      if (group.size === 0) this.listeners.delete(session.id);
    };
  }

  /** Several presses within a moment become one update. */
  private changed(session: LiveSession): void {
    this.onChange();
    if (this.timers.has(session.id)) return;
    this.timers.set(session.id, setTimeout(() => {
      this.timers.delete(session.id);
      this.broadcast(session);
    }, COALESCE_MS));
  }

  private broadcast(session: LiveSession): void {
    let board: string | undefined;
    for (const { audience, send } of this.listeners.get(session.id) ?? []) {
      send(audience.kind === 'board' ? (board ??= this.render(session, audience)) : this.render(session, audience));
    }
  }

  private render(session: LiveSession, audience: Audience): string {
    if (audience.kind === 'desk') return JSON.stringify({ changed: true });
    return JSON.stringify(audience.kind === 'board' ? this.board(session) : this.patient(session, audience.token));
  }

  /** Times drift even when nobody presses anything, for example during a long consultation. */
  async tick(): Promise<void> {
    const now = Date.now();
    for (const [id, loading] of this.sessions) {
      const session = await loading.catch(() => null);
      if (this.listeners.has(id) && session) {
        this.refresh(session, now);
        this.broadcast(session);
      } else if (!session || now - session.usedAt > IDLE_MS) this.sessions.delete(id);
    }
  }

  stop(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
  }
}
