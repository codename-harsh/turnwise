import { useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'wouter';
import { openSite } from '../led/cover.ts';
import { motionOn, saveMotion } from '../led/motion.ts';
import { PageLink } from '../led/PageLink.tsx';
import { Wall } from '../led/Wall.tsx';
import { readFollowing } from '../lib/following.ts';
import { Logo } from '../lib/ui.tsx';
import { Notice } from '../patient/Notice.tsx';
import { lineAt, numberAt } from './number.ts';
import type { Scene } from './scene.ts';
import './landing.css';

/** Below about 45 frames a second the picture gets fewer pixels, because smooth matters more than sharp here. */
const SLOW_FRAME_MS = 22;
const FRAMES_TO_JUDGE = 40;

const WALL_WIDE = ['Wait at home.'];
const WALL_TALL = ['Wait', 'at home.'];

/** [appears, fully there, starts to go, gone] in scroll progress. */
const STAGES = [
  { span: [-1, -1, 0.05, 0.09], still: 0 },
  { span: [0.13, 0.17, 0.26, 0.31], still: 0.22 },
  { span: [0.42, 0.47, 0.55, 0.59], still: 0.52 },
  { span: [0.7, 0.75, 0.82, 0.86], still: 0.78 },
  { span: [0.92, 0.97, 2, 2], still: 1 },
] as const;

export default function Landing() {
  const root = useRef<HTMLElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [notice, setNotice] = useState(() => lineAt(0));
  const [following] = useState(readFollowing);
  const [motion, setMotion] = useState(motionOn);

  // A layout effect stops the drawing loop in the same moment React removes the page.
  useLayoutEffect(() => {
    const page = root.current!, surface = canvas.current!;
    const stages = [...page.querySelectorAll<HTMLElement>('.stage')];
    const film = page.querySelector<HTMLElement>('.film')!;
    const pointer = { x: 0, y: 0, tx: 0, ty: 0 };
    let scene: Scene | undefined, frame = 0, progress = -1, closed = false, dirty = true, drawing = false;
    let frames: number[] = [], shownLine = '';
    document.documentElement.dataset.motion = motion ? 'full' : 'calm';

    const target = () => Math.min(1, Math.max(0, scrollY / Math.max(1, film.offsetHeight - innerHeight)));
    /** Calm mode shows five still pictures instead of a flight. */
    const nearestStill = (p: number) => (STAGES.findLast((s) => p >= s.span[0]) ?? STAGES[0]).still;

    const paint = (p: number) => {
      stages.forEach((el, i) => {
        const [a, b, c, d] = STAGES[i]!.span;
        const shown = Math.min(1, Math.max(0, Math.min((p - a) / (b - a || 1), (d - p) / (d - c || 1))));
        el.style.opacity = String(shown);
        el.style.transform = motion ? `translateY(${(1 - shown) * (p < b ? 26 : -26)}px)` : '';
        el.style.visibility = shown === 0 ? 'hidden' : 'visible';
      });
      const past = scrollY > film.offsetHeight - innerHeight * 0.4;
      page.classList.toggle('past', past);
      const next = lineAt(p), text = next.line.title + next.line.body;
      if (text !== shownLine) { shownLine = text; setNotice(next); }
    };

    const loop = (time: number) => {
      frame = requestAnimationFrame(loop);
      const goal = target();
      const wanted = motion ? goal : nearestStill(goal);
      const before = progress;
      const took = time - last;
      const dt = Math.min(0.05, took / 1000);
      last = time;
      // Only two drawn frames in a row say how long drawing takes.
      if (drawing && frames.push(took) === FRAMES_TO_JUDGE) {
        const middle = frames.sort((x, y) => x - y)[FRAMES_TO_JUDGE / 2]!;
        if (middle > SLOW_FRAME_MS && scene?.soften()) dirty = true;
        frames = [];
      }
      drawing = false;
      // The picture follows the scroll with a little weight. The factor uses real time, so 60 and 120 Hz screens feel alike.
      progress = progress < 0 || !motion ? wanted : progress + (wanted - progress) * (1 - Math.exp(-dt * 7));
      if (Math.abs(wanted - progress) < 0.00005) progress = wanted;
      if (motion) {
        pointer.x += (pointer.tx - pointer.x) * (1 - Math.exp(-dt * 4));
        pointer.y += (pointer.ty - pointer.y) * (1 - Math.exp(-dt * 4));
      }
      const pointerMoves = Math.abs(pointer.tx - pointer.x) + Math.abs(pointer.ty - pointer.y) > 0.0015;
      if (progress === before && !pointerMoves && !dirty) return; // nothing changed, so the GPU can rest
      paint(progress);
      if (scene && scrollY < film.offsetHeight) { scene.render(progress, pointer); drawing = true; }
      dirty = false;
    };
    let last = performance.now();

    const resize = () => { scene?.resize(surface.clientWidth, surface.clientHeight); dirty = true; };
    const visibility = () => { cancelAnimationFrame(frame); if (!document.hidden) { last = performance.now(); drawing = false; frame = requestAnimationFrame(loop); } };
    const move = (e: PointerEvent) => { if (e.pointerType === 'mouse') { pointer.tx = (e.clientX / innerWidth) * 2 - 1; pointer.ty = (e.clientY / innerHeight) * 2 - 1; } };

    frame = requestAnimationFrame(loop);
    document.addEventListener('visibilitychange', visibility);
    addEventListener('pointermove', move, { passive: true });
    const observer = new ResizeObserver(resize);
    observer.observe(surface);

    const room = import('./scene.ts')
      .then((m) => m.createScene(surface, innerWidth < 760))
      .then((ready) => {
        if (closed) return ready.dispose();
        scene = ready;
        resize();
        surface.classList.add('ready');
        if (import.meta.env.DEV || __PREVIEW__) Object.assign(window, { turnwiseScene: scene });
      })
      // No WebGL: the still picture behind the canvas stays, and the text tells the story.
      .catch((error) => console.warn('3D is not available', error));
    void openSite(numberAt(0), room);

    return () => {
      closed = true;
      cancelAnimationFrame(frame);
      observer.disconnect();
      document.removeEventListener('visibilitychange', visibility);
      removeEventListener('pointermove', move);
      scene?.dispose();
    };
  }, [motion]);

  return (
    <main className="landing" ref={root} key={String(motion)}>
      <header className="top">
        <Logo />
        <nav>
          <button className="motion" aria-pressed={motion} onClick={() => { saveMotion(!motion); setMotion(!motion); }}>Motion {motion ? 'on' : 'off'}</button>
          {!__PREVIEW__ && <Link href="/desk" className="button">For clinics</Link>}
        </nav>
      </header>

      <div className="film">
        <div className="view" aria-hidden="true"><canvas ref={canvas} /></div>
        <div className="live" aria-hidden="true"><Notice {...notice} /><p>On your phone</p></div>
        <div className="stages">
          <section className="stage">
            <h1>Skip the waiting room.</h1>
            <p>Your token number, live at the top of your phone. It rings when it is time to leave home.</p>
            <div className="actions">
              {!__PREVIEW__ && (following
                ? <Link href={`/t/${following.link}`} className="button primary">Back to token {following.label}</Link>
                : <PageLink href="/c" className="button primary">Connect to my clinic</PageLink>)}
              <PageLink href="/demo" className={__PREVIEW__ ? 'button primary' : 'button'}>Try the demo</PageLink>
            </div>
          </section>
          <section className="stage">
            <h2>Take a token. Go home.</h2>
            <p>Scan the QR at the reception desk and type your number. That is all. No app, no account.</p>
          </section>
          <section className="stage">
            <h2>Your number comes with you.</h2>
            <p>Who is with the doctor, how long you still have, how many are ahead. It keeps itself up to date.</p>
          </section>
          <section className="stage">
            <h2>It says when to leave.</h2>
            <p>It learns how long this doctor really takes and adds your travel time.</p>
          </section>
          <section className="stage">
            <h2>Walk in near your turn.</h2>
            <p>You skip the hours in a chair, not your place in the line.</p>
            <div className="actions"><PageLink href="/demo" className="button primary">Try it with two phones</PageLink></div>
          </section>
        </div>
      </div>

      <section className="clinic">
        <h2>For the clinic, it is one button.</h2>
        <div className="press" aria-hidden="true"><b>Next</b><span>Call 13</span></div>
        <div>
          <p>The reception desk presses Next. Every patient’s phone and the waiting room screen follow. It runs on any phone or computer with a browser, in Hindi and English, and it is free.</p>
          {!__PREVIEW__ && <Link href="/desk" className="button">Open a desk</Link>}
        </div>
      </section>

      <section className="proof">
        <h2>Two phones, no internet, one queue.</h2>
        <div className="merge" role="img" aria-label="Two desks press Next while offline. Both record: call token 13. After syncing, the queue is at 13, not 14.">
          <div><span>Reception, offline</span><b>call token 13</b></div>
          <div><span>Doctor’s phone, offline</span><b>call token 13</b></div>
          <div className="result"><span>Back online</span><b>13</b></div>
        </div>
        <p className="read">Turnwise never stores “add one”. It stores what happened, to whom. Two desks can say the same thing twice and the queue still moves by one.</p>
      </section>

      <section className="facts">
        <div><h2>It admits what it does not know.</h2><p>You get a range, not a promise. When the clinic goes offline, your phone says how old the number is.</p></div>
        <div><h2>It checks itself.</h2><p>Every predicted time is saved and compared with the real one. The clinic sees the error in minutes.</p></div>
        <div><h2>It knows a number, not a name.</h2><p>No patient names, phone numbers or illnesses. A token and a private link are enough.</p></div>
      </section>

      <footer className="end">
        <h2 className="unseen">Wait at home.</h2>
        <Wall wide={WALL_WIDE} tall={WALL_TALL} />
        <div className="end-row">
          <div className="actions">{!__PREVIEW__ && <PageLink href="/c" className="button primary">Connect to my clinic</PageLink>}<PageLink href="/demo" className="button">Try the demo</PageLink></div>
          <p>Turnwise is a student project by Harshvardhan Singh. <a href="https://github.com/codename-harsh" rel="noreferrer">github.com/codename-harsh</a></p>
        </div>
      </footer>
    </main>
  );
}
