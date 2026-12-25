import { describe, expect, it } from 'vitest';
import { buildQueue, HybridClock, nextNumber, parseBody, type EventBody, type QueueEvent } from '../src/index.ts';

const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 26, 12, 0);

/** Writes events the way one desk would. */
function desk(name: string) {
  const clock = new HybridClock(name);
  let i = 0;
  return (minute: number, body: EventBody): QueueEvent => {
    const at = T0 + minute * MIN;
    return { id: `${name}-event-${i++}`, device: name, hlc: clock.tick(at), at, body };
  };
}
const issue = (n: number, extra = {}): EventBody => ({ type: 'issue', token: `token-${n}`, lane: 'A', n, ...extra });
const call = (n: number): EventBody => ({ type: 'call', token: `token-${n}` });
const labels = (events: QueueEvent[]) => {
  const s = buildQueue(events);
  return { now: s.current && s.tokens.get(s.current)!.label, queue: s.queue.map((id) => s.tokens.get(id)!.label) };
};
const shuffle = <T,>(list: T[]): T[] => list.map((v) => [Math.random(), v] as const).sort((a, b) => a[0] - b[0]).map(([, v]) => v);

describe('two desks without internet', () => {
  const a = desk('desk-a');
  const b = desk('desk-b');
  const base = [1, 2, 3, 4].map((n) => a(0, issue(n)));
  const start = a(1, call(1));

  it('both pressing Next moves the queue by one, not two', () => {
    const events = [...base, start, a(5, call(2)), b(6, call(2))];
    expect(labels(events)).toEqual({ now: '2', queue: ['3', '4'] });
  });

  it('a late duplicate from a desk that fell behind does not pull the queue back', () => {
    const events = [...base, start, a(5, call(2)), a(9, call(3)), b(12, call(2))];
    expect(labels(events)).toEqual({ now: '3', queue: ['4'] });
  });

  it('gives the same queue for any arrival order, with repeats', () => {
    const events = [...base, start, a(5, call(2)), b(6, call(2)), b(7, { type: 'skip', token: 'token-3' }), a(8, { type: 'return', token: 'token-3' }), b(9, issue(9, { urgent: true })), a(11, call(9))];
    const expected = labels(events);
    for (let i = 0; i < 200; i++) expect(labels(shuffle([...events, ...events.slice(0, i % 10)]))).toEqual(expected);
  });
});

describe('queue rules', () => {
  it('puts urgent tokens ahead of normal ones but behind earlier urgent ones', () => {
    const d = desk('d');
    const events = [d(0, issue(1)), d(1, issue(2)), d(2, issue(3, { urgent: true })), d(3, issue(4, { urgent: true }))];
    expect(labels(events).queue).toEqual(['3', '4', '1', '2']);
  });

  it('brings a no-show back after two patients and does not count it as a consultation', () => {
    const d = desk('d');
    const events = [...[1, 2, 3, 4, 5].map((n) => d(0, issue(n))), d(1, call(1)), d(2, { type: 'skip', token: 'token-1' }), d(3, { type: 'return', token: 'token-1' })];
    const s = buildQueue(events);
    expect(labels(events).queue).toEqual(['2', '3', '1', '4', '5']);
    expect(s.consults).toEqual([]);
    expect(s.noShows).toBe(1);
  });

  it('undo restores the previous patient and their full consultation time', () => {
    const d = desk('d');
    const events = [d(0, issue(1)), d(0, issue(2)), d(1, call(1)), d(3, call(2))];
    const undo = d(4, { type: 'undo', event: events[3]!.id });
    expect(labels([...events, undo])).toEqual({ now: '1', queue: ['2'] });
    expect(buildQueue([...events, undo, d(11, call(2))]).consults).toEqual([10 * MIN]);
  });

  it('leaves breaks out of consultation time', () => {
    const d = desk('d');
    const events = [d(0, issue(1)), d(0, issue(2)), d(0, call(1)), d(4, { type: 'pause', minutes: 20 }), d(24, { type: 'resume' }), d(27, call(2))];
    expect(buildQueue(events).consults).toEqual([7 * MIN]);
  });

  it('never reuses the number of an undone token', () => {
    const d = desk('d');
    const events = [d(0, issue(1)), d(1, issue(2))];
    events.push(d(2, { type: 'undo', event: events[1]!.id }));
    expect(nextNumber(buildQueue(events), events, 'A')).toBe(3);
    expect(nextNumber(buildQueue(events), events, 'B')).toBe(1);
  });
});

it('clock never goes backwards, even when the phone time does', () => {
  const clock = new HybridClock('d');
  const first = clock.tick(5_000);
  const second = clock.tick(1_000);
  clock.observe('000000000009000.000004.other');
  const third = clock.tick(2_000);
  expect(first < second && second < third).toBe(true);
  expect(third > '000000000009000.000004.other').toBe(true);
});

it('rejects malformed event bodies', () => {
  for (const bad of [null, {}, { type: 'call' }, { type: 'issue', token: 'abcdefg', lane: 'a', n: 1 }, { type: 'pause', minutes: -5 }, { type: 'drop table' }]) expect(parseBody(bad)).toBeNull();
  expect(parseBody({ type: 'call', token: 'abcdefg', extra: '<script>' })).toEqual({ type: 'call', token: 'abcdefg' });
});
