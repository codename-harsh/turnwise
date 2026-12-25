import { clinicDay } from '@turnwise/core';

/** The token this phone followed last, so the way back does not depend on finding the link again. */
export interface Following { link: string; label: string; clinic: string; day: string }
const KEY = 'turnwise-following';

export function readFollowing(): Following | null {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Following | null;
    return saved?.day === clinicDay(Date.now()) ? saved : null;
  } catch { return null; }
}
export function saveFollowing(value: Omit<Following, 'day'> | null): void {
  try {
    if (value) localStorage.setItem(KEY, JSON.stringify({ ...value, day: clinicDay(Date.now()) }));
    else localStorage.removeItem(KEY);
  } catch { /* only a convenience */ }
}
