/**
 * Compares Turnwise's prediction with "patients ahead x fixed average" on INVENTED clinic days.
 * It shows the method is sound. It says nothing about a real clinic; /api/stats measures that.
 */
import { buildQueue, leaveAt, predict } from '../src/index.ts';
import { syntheticDay } from './simulate.ts';

const DAYS = 300, PATIENTS = 35, TOLD_AVERAGE = 6, TRAVEL = 20, MIN = 60_000;
const rows = [5, 10, 20].map((ahead) => ({ ahead, n: 0, err: 0, naiveErr: 0, inside: 0, before: 0, naiveMiss: 0, missed: 0, wait: 0 }));

for (let day = 0; day < DAYS; day++) {
  // The clinic says 6 minutes; the real mean lies anywhere from 4.5 to 8.5.
  const trueMean = 4.5 + (day % 9) * 0.5;
  const start = Date.UTC(2026, 0, 1, 11) + day * 86_400_000;
  const { events, calledAt } = syntheticDay(day + 1, PATIENTS, trueMean, start);
  const history = [1, 2, 3].flatMap((k) => buildQueue(syntheticDay(10_000 + day * 5 + k, PATIENTS, trueMean, start).events).consults);

  for (const row of rows) {
    const target = `sim-${day + 1}-t${row.ahead + 6}`;
    const madeAt = calledAt.get(`sim-${day + 1}-t6`)! + 2 * MIN;
    const state = buildQueue(events.filter((e) => e.at <= madeAt));
    const p = predict(state, { now: madeAt, history, averageMinutes: TOLD_AVERAGE }).get(target);
    if (!p) continue;
    const actual = calledAt.get(target)!;
    const naive = madeAt + row.ahead * TOLD_AVERAGE * MIN;
    row.n++;
    row.err += Math.abs(p.likely - actual) / MIN;
    row.naiveErr += Math.abs(naive - actual) / MIN;
    if (actual >= p.early && actual <= p.late) row.inside++;
    if (actual < p.early) row.before++;
    const arrive = Math.max(madeAt, leaveAt(p, TRAVEL)) + TRAVEL * MIN;
    if (leaveAt(p, TRAVEL) >= madeAt) { if (arrive > actual) row.missed++; row.wait += Math.max(0, actual - arrive) / MIN; row.naiveMiss++; }
  }
}
console.log(`Synthetic data: ${DAYS} invented days, ${PATIENTS} patients each. Not real clinic results.\n`);
console.table(rows.map((r) => ({
  'patients ahead': r.ahead, days: r.n,
  'Turnwise error (min)': (r.err / r.n).toFixed(1), 'fixed-average error (min)': (r.naiveErr / r.n).toFixed(1),
  'inside range (goal 80%)': `${((100 * r.inside) / r.n).toFixed(0)}%`, 'called before range (goal 10%)': `${((100 * r.before) / r.n).toFixed(0)}%`,
  'late if obeyed': r.naiveMiss ? `${((100 * r.missed) / r.naiveMiss).toFixed(0)}% of ${r.naiveMiss}` : '-',
})));
