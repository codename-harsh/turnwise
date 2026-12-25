import { useEffect, useRef } from 'react';
import { flow } from './flow.ts';

const WORDS = ['Take a token', 'Go home', 'See it move', 'Leave on time', 'Walk in'];

/** The story in one line. It runs by itself, faster with the scroll, and backwards on the way up. */
export function Ribbon({ motion }: { motion: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!motion) return;
    const track = ref.current!.firstElementChild as HTMLElement;
    let stop = (): void => {}, closed = false;
    void import('./gsap.ts').then(({ gsap, ScrollTrigger }) => {
      if (closed) return;
      let x = 0, direction = 1, seen = false;
      const trigger = ScrollTrigger.create({ trigger: ref.current, onToggle: (t) => { seen = t.isActive; } });
      const tick = (_time: number, ms: number) => {
        if (!seen) return;
        if (Math.abs(flow.speed) > 0.05) direction = Math.sign(flow.speed);
        const half = track.scrollWidth / 2;
        x = (x + (direction * 0.07 + flow.speed * 1.5) * Math.min(ms, 50)) % half;
        gsap.set(track, { x: -(x < 0 ? x + half : x), skewX: flow.speed * -9 });
      };
      gsap.ticker.add(tick);
      stop = () => { gsap.ticker.remove(tick); trigger.kill(); gsap.set(track, { clearProps: 'all' }); };
    });
    return () => { closed = true; stop(); };
  }, [motion]);
  return (
    <div className="ribbon" ref={ref} aria-hidden="true">
      {/* Two equal halves, so moving by one half looks like not moving at all. */}
      <div>{[0, 1].map((half) => <div key={half}>{[...WORDS, ...WORDS].map((w, i) => <span key={i}>{w}</span>)}</div>)}</div>
    </div>
  );
}
