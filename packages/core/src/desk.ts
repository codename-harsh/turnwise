import { clinicDay, HybridClock, sessionId } from './clock.ts';
import { newId, type EventBody, type QueueEvent } from './events.ts';
import { buildQueue, emptyState, nextNumber, type QueueState } from './queue.ts';

export interface StoredSession {
  events: QueueEvent[];
  /** Ids the server has not confirmed yet. */
  pending: string[];
  /** Position in the server's log up to which this device has read. */
  cursor: number;
}

/** IndexedDB in the app, plain memory in tests and in the demo. */
export interface DeskStorage {
  /** Must be atomic: two open tabs may not both hand out number 35. */
  update(session: string, change: (stored: StoredSession) => StoredSession): Promise<StoredSession>;
  sessionsWithPending(): Promise<string[]>;
}

export interface SyncRequest { session: string; cursor: number; events: QueueEvent[] }
export interface SyncResponse { events: QueueEvent[]; cursor: number; serverTime: number; history: number[] }
export type Transport = (request: SyncRequest) => Promise<SyncResponse>;

/** The server refused for good, for example because this desk was removed. Retrying cannot help. */
export class RejectedError extends Error {}

export interface DeskSnapshot {
  session: string;
  state: QueueState;
  pending: number;
  online: boolean;
  removed: boolean;
  history: number[];
}

const BATCH = 200;
const RETRY_MS = [1_000, 2_000, 5_000, 10_000, 20_000];

/**
 * One doctor's queue as one reception phone sees it. Every press is saved on the device first and sent later, so the queue
 * keeps moving without internet. The same class runs in the app, the demo and the tests.
 */
export class Desk {
  private readonly clock: HybridClock;
  private readonly listeners = new Set<() => void>();
  private snapshotValue: DeskSnapshot;
  private clockOffset = 0;
  private running: Promise<void> | null = null;
  private again = false;
  private failures = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;

  constructor(
    private readonly device: { id: string; lane: string; queueId: string },
    private readonly storage: DeskStorage,
    private readonly transport: Transport,
    private readonly wallClock: () => number = Date.now,
  ) {
    this.clock = new HybridClock(device.id);
    this.snapshotValue = { session: this.today(), state: emptyState(), pending: 0, online: true, removed: false, history: [] };
  }

  /** This device's time corrected by the server's, because phone clocks are often wrong. */
  now = (): number => this.wallClock() + this.clockOffset;
  getSnapshot = (): DeskSnapshot => this.snapshotValue;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  async start(): Promise<void> {
    this.stopped = false;
    await this.reload();
    void this.sync();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  /** Reads storage again, after another tab changed it or the day rolled over. */
  async reload(): Promise<void> {
    const session = this.today();
    this.show(session, await this.storage.update(session, (s) => s));
  }

  issue(urgent = false): Promise<QueueEvent | null> {
    return this.record((state, events) => ({
      type: 'issue', token: newId(), lane: this.device.lane, n: nextNumber(state, events, this.device.lane), ...(urgent && { urgent }),
    }));
  }

  /** Calls the next patient. When nobody is waiting it only ends the current consultation. */
  next(): Promise<QueueEvent | null> {
    return this.record((state) => {
      if (state.queue[0]) return { type: 'call', token: state.queue[0] };
      return state.current ? { type: 'finish', token: state.current } : null;
    });
  }

  act(body: Exclude<EventBody, { type: 'issue' | 'undo' }>): Promise<QueueEvent | null> {
    return this.record(() => body);
  }

  /** Takes back this desk's own latest press. Another desk's work is never undone from here. */
  undo(): Promise<QueueEvent | null> {
    return this.record((state) => {
      const last = state.applied.findLast((e) => e.device === this.device.id);
      return last ? { type: 'undo', event: last.id } : null;
    });
  }

  private async record(decide: (state: QueueState, events: QueueEvent[]) => EventBody | null): Promise<QueueEvent | null> {
    const session = this.today();
    let created: QueueEvent | null = null;
    const stored = await this.storage.update(session, (s) => {
      // Decide from what is stored right now, not from what the screen showed.
      created = null;
      const body = decide(buildQueue(s.events), s.events);
      if (!body) return s;
      for (const e of s.events) this.clock.observe(e.hlc);
      const at = Math.round(this.now());
      const event: QueueEvent = { id: newId(16), device: this.device.id, hlc: this.clock.tick(at), at, body };
      created = event;
      return { ...s, events: [...s.events, event], pending: [...s.pending, event.id] };
    });
    this.show(session, stored);
    void this.sync();
    return created;
  }

  /** Sends what is pending and fetches what is new. Safe to call at any time and as often as you like. */
  sync = (): Promise<void> => {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    clearTimeout(this.timer);
    this.running = this.syncAll().finally(() => {
      this.running = null;
      if (this.again && !this.stopped) {
        this.again = false;
        void this.sync();
      }
    });
    return this.running;
  };

  private async syncAll(): Promise<void> {
    if (this.stopped || this.snapshotValue.removed) return;
    try {
      const today = this.today();
      const older = (await this.storage.sessionsWithPending()).filter((s) => s !== today);
      for (const session of [...older, today]) await this.syncSession(session, session === today);
      this.failures = 0;
      this.patch({ online: true });
    } catch (error) {
      if (error instanceof RejectedError) return this.patch({ removed: true, online: false });
      this.patch({ online: false });
      this.timer = setTimeout(() => void this.sync(), RETRY_MS[Math.min(this.failures++, RETRY_MS.length - 1)]);
    }
  }

  private async syncSession(session: string, isToday: boolean): Promise<void> {
    for (;;) {
      const stored = await this.storage.update(session, (s) => s);
      const pending = new Set(stored.pending.slice(0, BATCH));
      const sentAt = this.wallClock();
      const reply = await this.transport({ session, cursor: stored.cursor, events: stored.events.filter((e) => pending.has(e.id)) });
      this.clockOffset = reply.serverTime - (sentAt + this.wallClock()) / 2;

      const merged = await this.storage.update(session, (s) => {
        const byId = new Map(s.events.map((e) => [e.id, e]));
        for (const e of reply.events) byId.set(e.id, e); // the server's copy wins
        return {
          events: [...byId.values()],
          pending: s.pending.filter((id) => !pending.has(id)),
          cursor: Math.max(s.cursor, reply.cursor),
        };
      });
      if (isToday) {
        this.snapshotValue = { ...this.snapshotValue, history: reply.history };
        this.show(session, merged);
      }
      if (merged.pending.length === 0 || pending.size === 0) return;
    }
  }

  private today(): string {
    return sessionId(this.device.queueId, clinicDay(this.now()));
  }

  private show(session: string, stored: StoredSession): void {
    this.patch({ session, state: buildQueue(stored.events), pending: stored.pending.length });
  }

  private patch(change: Partial<DeskSnapshot>): void {
    this.snapshotValue = { ...this.snapshotValue, ...change };
    for (const listener of this.listeners) listener();
  }
}

export class MemoryStorage implements DeskStorage {
  readonly sessions = new Map<string, StoredSession>();

  async update(session: string, change: (stored: StoredSession) => StoredSession): Promise<StoredSession> {
    const next = change(this.sessions.get(session) ?? { events: [], pending: [], cursor: 0 });
    this.sessions.set(session, next);
    return next;
  }

  async sessionsWithPending(): Promise<string[]> {
    return [...this.sessions].filter(([, s]) => s.pending.length > 0).map(([id]) => id);
  }
}
