import { buildQueue } from '@turnwise/core';
import type { Db } from './db.ts';
import type { EventLog } from './log.ts';

const MIN = 60_000;
const DAYS = 14;

export interface Accuracy {
  samples: number;
  /** Average distance between the promised and the real time, in minutes. */
  errorMinutes: number | null;
  /** The same for "patients ahead x the usual minutes", which is what a desk would guess. */
  simpleGuessErrorMinutes: number | null;
  insideRangePercent: number | null;
  calledTooEarlyPercent: number | null;
}
export interface Stats {
  days: number;
  served: number;
  noShows: number;
  medianConsultMinutes: number | null;
  /** From "I have arrived" to being called. Only patients who pressed that button count. */
  medianClinicWaitMinutes: number | null;
  clinicWaitSamples: number;
  first: Accuracy;
  near: Accuracy;
}

/** Compares what was promised with what happened. With no data it returns null, never a guess. */
export async function queueStats(db: Db, log: EventLog, queueId: string, averageMinutes: number): Promise<Stats> {
  const sessions = await db.query<{ id: string }>('SELECT id FROM sessions WHERE queue_id = $1 AND last_seq > 0 ORDER BY day DESC LIMIT $2', [queueId, DAYS]);
  const calledAt = new Map<string, number>();
  const consults: number[] = [];
  const waits: number[] = [];
  let noShows = 0;
  const days = await log.after(sessions.map(({ id }) => ({ id, seq: 0 })));
  for (const { events } of days.values()) {
    const state = buildQueue(events);
    consults.push(...state.consults);
    noShows += state.noShows;
    for (const t of state.tokens.values()) {
      if (t.calledAt === undefined || t.status === 'skipped') continue;
      calledAt.set(t.id, t.calledAt);
      if (t.arrivedAt !== undefined) waits.push(Math.max(0, t.calledAt - t.arrivedAt));
    }
  }
  const promises = await db.query<{ token_id: string; kind: string; made_at: number; ahead: number; early: number; likely: number; late: number }>(
    'SELECT token_id, kind, made_at, ahead, early, likely, late FROM predictions WHERE session_id = ANY($1::text[])', [sessions.map((s) => s.id)]);

  const accuracy = (kind: string): Accuracy => {
    const pairs = promises.flatMap((p) => {
      const actual = calledAt.get(p.token_id);
      return p.kind === kind && actual !== undefined && actual > Number(p.made_at) ? [{ ...p, actual }] : [];
    });
    const mean = (f: (p: (typeof pairs)[number]) => number): number | null =>
      pairs.length === 0 ? null : round(pairs.reduce((sum, p) => sum + f(p), 0) / pairs.length);
    return {
      samples: pairs.length,
      errorMinutes: mean((p) => Math.abs(p.actual - Number(p.likely)) / MIN),
      simpleGuessErrorMinutes: mean((p) => Math.abs(p.actual - (Number(p.made_at) + p.ahead * averageMinutes * MIN)) / MIN),
      insideRangePercent: mean((p) => (p.actual >= Number(p.early) && p.actual <= Number(p.late) ? 100 : 0)),
      calledTooEarlyPercent: mean((p) => (p.actual < Number(p.early) ? 100 : 0)),
    };
  };
  return {
    days: sessions.length, served: consults.length, noShows, medianConsultMinutes: median(consults),
    medianClinicWaitMinutes: median(waits), clinicWaitSamples: waits.length, first: accuracy('first'), near: accuracy('near'),
  };
}

const round = (n: number): number => Math.round(n * 10) / 10;
function median(list: number[]): number | null {
  if (list.length === 0) return null;
  const s = [...list].sort((a, b) => a - b);
  return round((s[Math.floor((s.length - 1) / 2)]! + s[Math.ceil((s.length - 1) / 2)]!) / 2 / MIN);
}
