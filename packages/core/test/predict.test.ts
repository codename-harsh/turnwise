import { expect, it } from 'vitest';
import { buildQueue, leaveAt, predict } from '../src/index.ts';
import { syntheticDay } from '../scripts/simulate.ts';

const MIN = 60_000;
const start = Date.UTC(2026, 11, 26, 11);
const day = syntheticDay(7, 30, 6, start);
const at = day.calledAt.get('sim-7-t8')! + MIN;
const state = buildQueue(day.events.filter((e) => e.at <= at));

it('is repeatable, ordered, and later for patients further back', () => {
  const run = () => [...predict(state, { now: at, averageMinutes: 6 }).values()];
  expect(run()).toEqual(run());
  run().forEach((p, i, all) => {
    expect(p.early <= p.likely && p.likely <= p.late).toBe(true);
    if (i > 0) expect(p.likely).toBeGreaterThan(all[i - 1]!.likely);
  });
});

it('moves everyone back when the doctor takes a break', () => {
  const id = state.queue[4]!;
  const before = predict(state, { now: at, averageMinutes: 6 }).get(id)!;
  const after = predict({ ...state, pause: { since: at, until: at + 30 * MIN } }, { now: at, averageMinutes: 6 }).get(id)!;
  expect((after.likely - before.likely) / MIN).toBeCloseTo(30, 0);
});

it('learns a slow day', () => {
  const slow = { ...state, consults: state.consults.map(() => 12 * MIN) };
  const id = state.queue[9]!;
  const options = { now: at, averageMinutes: 6 };
  expect(predict(slow, options).get(id)!.likely).toBeGreaterThan(predict(state, options).get(id)!.likely + 15 * MIN);
});

it('tells people further away to leave earlier', () => {
  const p = predict(state, { now: at, averageMinutes: 6 }).get(state.queue[9]!)!;
  expect(leaveAt(p, 10) - leaveAt(p, 40)).toBe(30 * MIN);
});

it('stays inside its own range about as often as it promises (invented days)', () => {
  let inside = 0, before = 0;
  const days = 150;
  for (let s = 1; s <= days; s++) {
    const { events, calledAt } = syntheticDay(s, 30, 6, start);
    const now = calledAt.get(`sim-${s}-t6`)! + MIN;
    const p = predict(buildQueue(events.filter((e) => e.at <= now)), { now, averageMinutes: 6 }).get(`sim-${s}-t16`)!;
    const actual = calledAt.get(`sim-${s}-t16`)!;
    if (actual < p.early) before++;
    else if (actual <= p.late) inside++;
  }
  expect(inside / days).toBeGreaterThan(0.65);
  expect(before / days).toBeLessThan(0.18);
});
