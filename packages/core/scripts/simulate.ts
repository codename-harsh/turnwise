import { HybridClock, type EventBody, type QueueEvent } from '../src/index.ts';

/** Repeatable random numbers, so every run of the backtest prints the same table. */
export function rng(seed: number) {
  let a = seed;
  const next = () => { a = (Math.imul(a, 1664525) + 1013904223) >>> 0; return a / 4294967296; };
  const normal = () => Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());
  return { next, normal };
}

export interface SyntheticDay { events: QueueEvent[]; calledAt: Map<string, number> }

/** One invented clinic evening: skewed consultations, a doctor whose pace differs by day, no-shows, sometimes a break. */
export function syntheticDay(seed: number, patients: number, meanMinutes: number, start: number): SyntheticDay {
  const { next, normal } = rng(seed);
  const clock = new HybridClock('sim');
  const events: QueueEvent[] = [];
  const calledAt = new Map<string, number>();
  let i = 0;
  const add = (at: number, body: EventBody) => events.push({ id: `sim-${seed}-${i++}`, device: 'sim', hlc: clock.tick(at), at, body });
  const token = (n: number) => `sim-${seed}-t${n}`;
  for (let n = 1; n <= patients; n++) add(start + n, { type: 'issue', token: token(n), lane: 'A', n });

  const pace = Math.exp(normal() * 0.18);
  const breakAfter = next() < 0.35 ? 5 + Math.floor(next() * (patients - 8)) : -1;
  let t = start + 60_000;
  for (let n = 1; n <= patients; n++) {
    add(t, { type: 'call', token: token(n) });
    calledAt.set(token(n), t);
    if (next() < 0.06) { t += 45_000; add(t, { type: 'skip', token: token(n) }); continue; }
    t += Math.max(60_000, meanMinutes * 60_000 * pace * Math.exp(normal() * 0.55 - 0.15));
    if (n === breakAfter) { add(t, { type: 'finish', token: token(n) }); add(t + 1, { type: 'pause', minutes: 15 }); t += (10 + next() * 12) * 60_000; }
  }
  return { events, calledAt };
}
