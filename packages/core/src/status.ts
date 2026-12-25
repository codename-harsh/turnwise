import { leaveAt } from './predict.ts';
import { clock, clockDown } from './time.ts';
import type { PatientView } from './view.ts';

export type Lang = 'en' | 'hi';
export interface StatusLine { title: string; body: string }

/** Older than this, the clinic's numbers may be behind the real queue. */
export const STALE_MS = 90_000;

const EN = {
  soon: 'Under 5 min', wait: (h: number, m: number) => [h && `${h} h`, m && `${m} min`].filter(Boolean).join(' '),
  numbers: (now: string | null, you: string) => `${now ? `Now ${now} · ` : ''}You ${you}`, next: 'You are next',
  ahead: (n: number) => `${n} ahead of you.`, leave: (at: string) => `Leave at ${at}.`, go: 'Leave now.', here: 'You are at the clinic.',
  away: (at: string) => `Doctor back at ${at}.`, stale: 'The clinic is offline, so this may be old.',
  closed: 'The clinic has closed for today', call: 'Please call the clinic about your visit.',
};
const HI: typeof EN = {
  soon: '5 मिनट से कम', wait: (h, m) => [h && `${h} घंटा`, m && `${m} मिनट`].filter(Boolean).join(' '),
  numbers: (now, you) => `${now ? `अभी ${now} · ` : ''}आप ${you}`, next: 'अगला नंबर आपका',
  ahead: (n) => `आपसे आगे ${n}.`, leave: (at) => `${at} पर निकलिए।`, go: 'अभी निकलिए।', here: 'आप क्लिनिक में हैं।',
  away: (at) => `डॉक्टर ${at} तक आएँगे।`, stale: 'क्लिनिक का इंटरनेट बंद है, जानकारी पुरानी हो सकती है।',
  closed: 'क्लिनिक आज के लिए बंद है', call: 'अपनी विज़िट के लिए क्लिनिक को फ़ोन करें।',
};

/** Steps of five minutes: exact minutes would promise more than a clinic can keep. */
export function waitText(ms: number, lang: Lang): string {
  const t = lang === 'hi' ? HI : EN;
  const minutes = Math.round(ms / 300_000) * 5;
  return minutes < 5 ? t.soon : t.wait(Math.floor(minutes / 60), minutes % 60);
}

/**
 * The one line that stays at the top of a patient's phone while they wait.
 * It changes only when there is something new to read, so an equal text means nothing needs sending.
 */
export function statusLine(view: PatientView, travelMinutes: number, lang: Lang, now: number): StatusLine | null {
  const t = lang === 'hi' ? HI : EN;
  const p = view.prediction;
  if (view.status !== 'waiting') return null;
  if (view.closed) return { title: t.closed, body: t.call };
  if (!p) return null;
  const numbers = t.numbers(view.nowServing, view.label);
  const leave = leaveAt(p, travelMinutes);
  const place = view.arrived ? t.here : now >= leave ? t.go : t.leave(clockDown(leave));
  const stale = view.deskSeenAt !== null && now - view.deskSeenAt > STALE_MS;
  return {
    title: `${p.ahead <= 1 ? t.next : waitText(p.likely - now, lang)} · ${numbers}`,
    body: [place, stale ? t.stale : view.pausedUntil !== null ? t.away(clock(view.pausedUntil)) : p.ahead > 1 && t.ahead(p.ahead)].filter(Boolean).join(' '),
  };
}
