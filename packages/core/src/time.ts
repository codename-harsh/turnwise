const clockFormat = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' });
/** 6:40, without am/pm: a token is always for today. */
export const clock = (at: number): string => clockFormat.format(at).replace(/\s?[ap]\.?m\.?/i, '');
const FIVE = 5 * 60_000;
/** Rounded so the time on the phone does not wobble. Leaving is rounded early, never late. */
export const clockDown = (at: number): string => clock(Math.floor(at / FIVE) * FIVE);
export const clockUp = (at: number): string => clock(Math.ceil(at / FIVE) * FIVE);
