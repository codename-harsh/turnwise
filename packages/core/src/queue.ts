import { tokenLabel, type QueueEvent } from './events.ts';

export type TokenStatus = 'waiting' | 'serving' | 'done' | 'skipped' | 'left';

export interface Token {
  id: string;
  label: string;
  lane: string;
  n: number;
  urgent: boolean;
  status: TokenStatus;
  issuedAt: number;
  arrivedAt?: number;
  calledAt?: number;
  finishedAt?: number;
}

export interface QueueState {
  tokens: Map<string, Token>;
  /** Waiting token ids, next patient first. */
  queue: string[];
  current: string | null;
  pause: { since: number; until: number } | null;
  closed: boolean;
  /** Finished consultations in ms, oldest first, with breaks taken out. */
  consults: number[];
  noShows: number;
  /** Events that actually changed something, oldest first. The last one is what Undo removes. */
  applied: QueueEvent[];
}

/** A patient who missed their turn goes back in after this many others. */
const RETURN_AFTER = 2;

export const emptyState = (): QueueState => ({
  tokens: new Map(), queue: [], current: null, pause: null, closed: false, consults: [], noShows: 0, applied: [],
});

/**
 * Builds the queue from its events. The result depends only on which events are present,
 * not on the order or the number of times they arrived, so every device that has the same
 * events shows the same queue.
 */
export function buildQueue(events: Iterable<QueueEvent>): QueueState {
  const unique = new Map<string, QueueEvent>();
  const undone = new Set<string>();
  for (const event of events) {
    unique.set(event.id, event);
    if (event.body.type === 'undo') undone.add(event.body.event);
  }
  const ordered = [...unique.values()]
    .filter((e) => e.body.type !== 'undo' && !undone.has(e.id))
    .sort((a, b) => (a.hlc < b.hlc ? -1 : a.hlc > b.hlc ? 1 : 0));

  const state = emptyState();
  let pausedMs = 0; // breaks taken during the consultation in progress
  for (const event of ordered) {
    if (apply(event)) state.applied.push(event);
  }
  return state;

  function endPause(at: number): void {
    if (!state.pause) return;
    if (state.current) pausedMs += Math.max(0, at - state.pause.since);
    state.pause = null;
  }

  function endCurrent(at: number, outcome: 'done' | 'skipped'): void {
    const token = state.current && state.tokens.get(state.current);
    if (!token) return;
    token.status = outcome;
    token.finishedAt = at;
    if (outcome === 'done') state.consults.push(Math.max(0, at - token.calledAt! - pausedMs));
    else state.noShows += 1;
    state.current = null;
    pausedMs = 0;
  }

  function dequeue(id: string): void {
    const i = state.queue.indexOf(id);
    if (i >= 0) state.queue.splice(i, 1);
  }

  /** Returns false when the event no longer makes sense, for example a second call for the same token. */
  function apply({ at, body }: QueueEvent): boolean {
    switch (body.type) {
      case 'issue': {
        if (state.tokens.has(body.token)) return false;
        const urgent = body.urgent === true;
        state.tokens.set(body.token, {
          id: body.token, lane: body.lane, n: body.n, label: tokenLabel(body.lane, body.n), urgent, status: 'waiting', issuedAt: at,
        });
        const firstNormal = state.queue.findIndex((id) => !state.tokens.get(id)!.urgent);
        if (urgent && firstNormal >= 0) state.queue.splice(firstNormal, 0, body.token);
        else state.queue.push(body.token);
        return true;
      }
      case 'pause':
        endPause(at);
        state.pause = { since: at, until: at + body.minutes * 60_000 };
        return true;
      case 'resume':
        if (!state.pause) return false;
        endPause(at);
        return true;
      case 'close':
        if (state.closed) return false;
        endPause(at);
        endCurrent(at, 'done');
        state.closed = true;
        return true;
      case 'reopen':
        if (!state.closed) return false;
        state.closed = false;
        return true;
      case 'undo':
        return false;
    }

    const token = state.tokens.get(body.token);
    if (!token) return false;
    switch (body.type) {
      case 'call':
        if (token.status === 'serving' || token.status === 'done') return false;
        endPause(at);
        endCurrent(at, 'done');
        dequeue(token.id);
        token.status = 'serving';
        token.calledAt = at;
        delete token.finishedAt;
        state.current = token.id;
        pausedMs = 0;
        return true;
      case 'finish':
        if (state.current !== token.id) return false;
        endPause(at);
        endCurrent(at, 'done');
        return true;
      case 'skip':
        if (state.current === token.id) endCurrent(at, 'skipped');
        else if (token.status === 'waiting') {
          dequeue(token.id);
          token.status = 'skipped';
          state.noShows += 1;
        } else return false;
        return true;
      case 'return':
        if (token.status !== 'skipped' && token.status !== 'left') return false;
        token.status = 'waiting';
        delete token.calledAt;
        delete token.finishedAt;
        state.queue.splice(Math.min(RETURN_AFTER, state.queue.length), 0, token.id);
        return true;
      case 'arrive':
        if (token.arrivedAt !== undefined || token.status === 'done') return false;
        token.arrivedAt = at;
        return true;
      case 'leave':
        if (token.status !== 'waiting' && token.status !== 'skipped') return false;
        dequeue(token.id);
        token.status = 'left';
        return true;
    }
  }
}

export function nextNumber(state: QueueState, events: Iterable<QueueEvent>, lane: string): number {
  // Undone tokens keep their number: the paper slip may already be in someone's hand.
  let highest = 0;
  for (const token of state.tokens.values()) if (token.lane === lane) highest = Math.max(highest, token.n);
  for (const { body } of events) if (body.type === 'issue' && body.lane === lane) highest = Math.max(highest, body.n);
  return highest + 1;
}
