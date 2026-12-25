const KEY = 'turnwise-motion';

/** On for everyone until they switch it off with the button on the landing page. The choice is remembered. */
export function motionOn(): boolean {
  try { return localStorage.getItem(KEY) !== 'off'; } catch { return true; }
}
export function saveMotion(on: boolean): void {
  try { localStorage.setItem(KEY, on ? 'on' : 'off'); } catch { /* still works for this visit */ }
}
