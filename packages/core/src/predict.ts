import type { QueueState } from './queue.ts';

export interface Prediction {
  ahead: number;
  /** Epoch ms. One time in ten the turn comes before `early`, and one in ten after `late`. */
  early: number;
  likely: number;
  late: number;
}

export interface PredictOptions {
  now: number;
  /** Consultation lengths in ms from this doctor's recent days. */
  history?: readonly number[];
  /** Used until there is any history. */
  averageMinutes: number;
  runs?: number;
}

/** How many of today's patients the doctor's past is worth. After 6 patients, today counts more. */
const HISTORY_WEIGHT = 6;
const HISTORY_LIMIT = 200;
const MISTAP_MS = 20_000;
const NO_SHOW_MS = 40_000;
/** Consultation lengths relative to the average, right-skewed the way real ones are. */
const TYPICAL_SPREAD = [0.35, 0.5, 0.65, 0.75, 0.85, 1, 1.1, 1.3, 1.6, 1.9];

/**
 * Plays the rest of the queue many times. In each run every patient gets a random real
 * consultation length, so slow patients, no-shows and an unusual day all end up in the spread
 * of finishing times. The 10th percentile of that spread is what "leave home" is built on.
 */
export function predict(state: QueueState, options: PredictOptions): Map<string, Prediction> {
  const { now, averageMinutes, runs = 400 } = options;
  const waiting = state.queue;
  const result = new Map<string, Prediction>();
  if (waiting.length === 0) return result;

  const today = state.consults.filter((ms) => ms > MISTAP_MS).slice(-30);
  const usual = (options.history ?? []).filter((ms) => ms > MISTAP_MS).slice(-HISTORY_LIMIT);
  const past = usual.length >= 10 ? usual : TYPICAL_SPREAD.map((x) => x * averageMinutes * 60_000);
  const useToday = today.length / (today.length + HISTORY_WEIGHT);
  const noShowRate = (state.noShows + 0.5) / (state.noShows + state.consults.length + 10);

  const random = seeded(waiting.length * 7919 + state.consults.length);
  const pick = (list: readonly number[]): number => list[Math.floor(random() * list.length)]!;
  const start = state.pause ? Math.max(now, state.pause.until) : now;
  const current = state.current ? state.tokens.get(state.current) : undefined;
  const elapsed = current ? Math.max(0, (state.pause?.since ?? now) - current.calledAt!) : 0;

  const times = waiting.map(() => new Float64Array(runs));
  const deck: number[] = new Array(12);
  for (let run = 0; run < runs; run++) {
    // Today's true pace is unknown, so each run first assumes a slightly different one.
    for (let i = 0; i < deck.length; i++) deck[i] = random() < useToday ? pick(today) : pick(past);
    let clock = start;
    if (current) clock += remaining(deck, elapsed, random);
    for (let i = 0; i < waiting.length; i++) {
      times[i]![run] = clock;
      clock += random() < noShowRate ? NO_SHOW_MS : pick(deck);
    }
  }

  waiting.forEach((id, ahead) => {
    const sorted = times[ahead]!.sort();
    const at = (q: number): number => sorted[Math.floor(q * (runs - 1))]!;
    result.set(id, { ahead: ahead + (current ? 1 : 0), early: at(0.1), likely: at(0.5), late: at(0.9) });
  });
  return result;
}

/** A consultation already running for 9 minutes can only be one of the lengths above 9. */
function remaining(deck: readonly number[], elapsed: number, random: () => number): number {
  const longer = deck.filter((ms) => ms > elapsed);
  if (longer.length > 0) return longer[Math.floor(random() * longer.length)]! - elapsed;
  const mean = deck.reduce((a, b) => a + b, 0) / deck.length;
  return -Math.log(1 - random()) * mean * 0.4;
}

/** Same queue, same answer. Without a seed the time on a patient's phone would flicker. */
function seeded(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Time to find parking, climb the stairs and sit down. */
export const ARRIVAL_BUFFER_MIN = 5;

export const leaveAt = (p: Prediction, travelMinutes: number): number =>
  p.early - (travelMinutes + ARRIVAL_BUFFER_MIN) * 60_000;
