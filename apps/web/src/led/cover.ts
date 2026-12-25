import { createLed, type Led } from './led.ts';
import { motionOn } from './motion.ts';
import './led.css';

const PITCH = 15;
const CLOSE_MS = 430, OPEN_MS = 620;
/** A slow page is shown as it is rather than hidden for longer. */
const LONGEST_WAIT_MS = 1_500;
type Point = [number, number];

function createCover(): { canvas: HTMLCanvasElement; led: Led } | null {
  const canvas = document.createElement('canvas');
  canvas.className = 'cover';
  canvas.setAttribute('aria-hidden', 'true');
  document.body.append(canvas);
  const led = createLed(canvas, PITCH);
  if (!led) { canvas.remove(); return null; }
  led.resize();
  return { canvas, led };
}

/** Runs from 0 to 1. The timer is the way out when the tab is hidden and no frames are drawn. */
function animate(ms: number, frame: (t: number) => void): Promise<void> {
  return new Promise((done) => {
    const start = performance.now();
    const late = setTimeout(() => { frame(1); done(); }, ms + 400);
    const step = () => {
      const t = Math.min(1, (performance.now() - start) / ms);
      frame(t);
      if (t < 1) requestAnimationFrame(step);
      else { clearTimeout(late); done(); }
    };
    step();
  });
}
const smooth = (t: number): number => t * t * (3 - 2 * t);
const pause = (ms: number): Promise<void> => new Promise((r) => { setTimeout(r, ms); });

/** One cover at a time. Whoever presses a link during the opening gets the page at once. */
let busy = false;

/** Lights spread from the pressed button, the page changes behind them, and they go out again. */
export async function changePage(origin: Point, change: () => void): Promise<void> {
  const cover = busy || !motionOn() ? null : createCover();
  if (!cover) return change();
  busy = true;
  try {
    await animate(CLOSE_MS, (t) => cover.led.draw({ cover: smooth(t), origin }));
    const before = document.querySelector('main');
    change();
    for (let waited = 0; waited < LONGEST_WAIT_MS && [null, before].includes(document.querySelector('main')); waited += 30) await pause(30);
    await animate(OPEN_MS, (t) => cover.led.draw({ cover: 1 - smooth(t), origin }));
  } finally {
    cover.led.dispose();
    cover.canvas.remove();
    busy = false;
  }
}

const SHORTEST_MS = 1_000, LONGEST_MS = 3_200;
let opened = false;

/**
 * The first screen: the board counts up while the 3D room is really loading, and stops at the number
 * that hangs on the wall of that room. Any touch, key or scroll skips it.
 */
export async function openSite(last: number, ready: Promise<unknown>): Promise<void> {
  const cameBack = (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.type === 'back_forward';
  if (opened || !motionOn() || cameBack || scrollY > 0) { opened = true; return; }
  opened = true;
  const cover = createCover();
  if (!cover) return;
  busy = true;
  const events = ['pointerdown', 'keydown', 'wheel', 'touchmove'] as const;
  let skip = false, isReady = false;
  const stop = () => { skip = true; };
  events.forEach((e) => addEventListener(e, stop, { passive: true, once: true }));
  void ready.catch(() => {}).then(() => { isReady = true; });
  const middle: Point = [innerWidth / 2, innerHeight / 2];
  try {
    const start = performance.now();
    let shown = 0;
    for (;;) {
      const passed = performance.now() - start;
      const finished = skip || passed > LONGEST_MS || (isReady && passed > SHORTEST_MS);
      // It waits one number before the end until the room is there.
      const number = finished ? last : Math.min(last - 1, 1 + Math.floor((passed / SHORTEST_MS) * (last - 1)));
      if (number !== shown) { shown = number; cover.led.write([String(number)], 0.6); cover.led.draw({ cover: 1, origin: middle }); }
      if (finished) break;
      await pause(30);
    }
    if (!skip) await pause(260);
    await animate(skip ? 300 : 900, (t) => cover.led.draw({ cover: 1 - smooth(t), origin: middle }));
  } finally {
    events.forEach((e) => removeEventListener(e, stop));
    cover.led.dispose();
    cover.canvas.remove();
    busy = false;
  }
}
