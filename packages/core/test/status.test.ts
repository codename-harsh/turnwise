import { describe, expect, it } from 'vitest';
import { statusLine, waitText, type PatientView } from '../src/index.ts';

const MIN = 60_000;
const now = Date.parse('2026-12-25T10:00:00+05:30');
const view = (change: Partial<PatientView> = {}): PatientView => ({
  clinic: { name: 'C', doctor: 'D' }, label: '18', status: 'waiting', urgent: false, arrived: false, nowServing: '13', own: true,
  prediction: { ahead: 5, early: now + 20 * MIN, likely: now + 26 * MIN, late: now + 40 * MIN }, pausedUntil: null, closed: false, deskSeenAt: now, serverTime: now, ...change,
});

describe('the live line', () => {
  it('says the wait, both numbers and when to leave', () => {
    expect(statusLine(view(), 10, 'en', now)).toEqual({ title: '25 min · Now 13 · You 18', body: 'Leave at 10:05. 5 ahead of you.' });
    expect(statusLine(view(), 10, 'hi', now)!.title).toBe('25 मिनट · अभी 13 · आप 18');
  });
  it('says go when the travel time no longer fits', () => {
    expect(statusLine(view(), 30, 'en', now)!.body).toBe('Leave now. 5 ahead of you.');
  });
  it('knows a patient who is already there, and one who is next', () => {
    expect(statusLine(view({ arrived: true }), 30, 'en', now)!.body).toMatch(/^You are at the clinic/);
    expect(statusLine(view({ prediction: { ...view().prediction!, ahead: 1 } }), 30, 'en', now)!.title).toBe('You are next · Now 13 · You 18');
  });
  it('admits when the numbers may be old', () => {
    expect(statusLine(view({ deskSeenAt: now - 5 * MIN }), 10, 'en', now)!.body).toContain('may be old');
  });
  it('stays the same while nothing worth reading has changed', () => {
    expect(statusLine(view({ deskSeenAt: now + MIN }), 10, 'en', now + MIN)).toEqual(statusLine(view(), 10, 'en', now));
  });
  it('ends with the visit', () => {
    for (const status of ['serving', 'done', 'left', 'skipped'] as const) expect(statusLine(view({ status }), 10, 'en', now)).toBeNull();
  });
  it('writes long waits in hours', () => {
    expect([2, 58, 88].map((m) => waitText(m * MIN, 'en'))).toEqual(['Under 5 min', '1 h', '1 h 30 min']);
  });
});
