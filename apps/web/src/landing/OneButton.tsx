import { useEffect, useRef, useState } from 'react';
import { waitText, type StatusLine } from '@turnwise/core';
import { Notice } from '../patient/Notice.tsx';

const FIRST = 12, PRESSES = 9;
const MINUTES_EACH = 6;
const PATIENTS = [{ token: 14, leave: '' }, { token: 17, leave: '6:25' }, { token: 21, leave: '6:50' }];

function phone(token: number, leave: string, now: number): { line: StatusLine; go: boolean; done: boolean } {
  const ahead = token - now, wait = ahead * MINUTES_EACH;
  if (ahead < 0) return { line: { title: 'All done', body: 'Take care.' }, go: false, done: true };
  if (ahead === 0) return { line: { title: 'It is your turn', body: `Token ${token}: please go in to the doctor.` }, go: true, done: false };
  const go = wait <= 18;
  return { line: { title: `${waitText(wait * 60_000, 'en')} · Now ${now} · You ${token}`, body: `${go ? 'Leave now.' : `Leave at ${leave}.`} ${ahead} ahead of you.` }, go, done: false };
}

/** One press at the desk, and every phone changes. The scroll presses the button, and so can the visitor. */
export function OneButton({ motion }: { motion: boolean }) {
  const track = useRef<HTMLDivElement>(null);
  const [scrolled, setScrolled] = useState(0);
  const [pressed, setPressed] = useState(0);
  const tools = useRef<typeof import('./gsap.ts') | null>(null);
  const last = PATIENTS.at(-1)!.token;
  const now = Math.min(last, FIRST + scrolled + pressed);

  useEffect(() => {
    if (!motion) return;
    let stop = (): void => {}, closed = false;
    void import('./gsap.ts').then((m) => {
      if (closed) return;
      tools.current = m;
      const trigger = m.ScrollTrigger.create({ trigger: track.current, start: 'top top', end: 'bottom bottom', onUpdate: (t) => setScrolled(Math.min(PRESSES, Math.floor(t.progress * (PRESSES + 1)))) });
      stop = () => trigger.kill();
    });
    return () => { closed = true; stop(); };
  }, [motion]);

  useEffect(() => {
    const gsap = tools.current?.gsap, stage = track.current!;
    if (!gsap || now === FIRST) return;
    const button = stage.querySelector('.press'), cards = stage.querySelectorAll('.phones .notice'), wave = stage.querySelector('.wave');
    gsap.fromTo(button, { scale: 0.95, y: 6 }, { scale: 1, y: 0, duration: 0.7, ease: 'elastic.out(1, .5)', overwrite: true });
    gsap.fromTo(wave, { scale: 0.2, opacity: 0.9 }, { scale: 1, opacity: 0, duration: 0.9, ease: 'power2.out', overwrite: true });
    gsap.fromTo(cards, { x: -14 }, { x: 0, duration: 0.6, ease: 'back.out(3)', stagger: 0.07, delay: 0.08, overwrite: true });
  }, [now]);

  return (
    <div className="stage-track" ref={track}>
      <section className="clinic">
        <h2 data-rise>For the clinic, it is one button.</h2>
        <div className="press-side">
          <i className="wave" aria-hidden="true" />
          <button className="press" onClick={() => setPressed((n) => (now >= last ? -scrolled : n + 1))}><b>Next</b><span>{now >= last ? 'Start again' : `Call ${now + 1}`}</span></button>
        </div>
        <ul className="phones" aria-label="Three patients' phones">
          {PATIENTS.map(({ token, leave }) => {
            const { line, go, done } = phone(token, leave, now);
            return <li key={token} className={done ? 'done' : undefined}><Notice line={line} go={go} /></li>;
          })}
        </ul>
      </section>
    </div>
  );
}
