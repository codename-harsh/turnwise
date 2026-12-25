import { useEffect, useRef } from 'react';
import { createLed } from './led.ts';
import { motionOn } from './motion.ts';
import './led.css';

/** The words in lights. They follow the pointer, and a press sends a ring through the whole wall. */
export function Wall({ wide, tall }: { wide: string[]; tall: string[] }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // A new canvas each time: one that has given its 3D context back cannot be used again.
    const canvas = document.createElement('canvas');
    ref.current!.replaceChildren(canvas);
    const led = createLed(canvas, innerWidth < 760 ? 7 : 12);
    if (!led) { canvas.remove(); return; }
    const still = !motionOn();
    const pointer = { x: -999, y: -999, tx: -999, ty: -999, glow: 0, inside: false };
    let frame = 0, pressed = 0, rippleAt: [number, number] = [0, 0], last = 0;

    const draw = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const follow = 1 - Math.exp(-dt * 9);
      pointer.x += (pointer.tx - pointer.x) * follow;
      pointer.y += (pointer.ty - pointer.y) * follow;
      pointer.glow += (Number(pointer.inside) - pointer.glow) * (1 - Math.exp(-dt * 5));
      const ripple = pressed ? (now - pressed) / 1000 : -1;
      if (ripple > 4) pressed = 0;
      led.draw({ time: still ? 0 : now / 1000, pointer: [pointer.x, pointer.y], glow: pointer.glow, ripple, rippleAt });
    };
    const loop = (now: number) => { frame = requestAnimationFrame(loop); draw(now); };
    const place = (e: PointerEvent): [number, number] => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    const move = (e: PointerEvent) => {
      [pointer.tx, pointer.ty] = place(e);
      if (!pointer.inside) { pointer.x = pointer.tx; pointer.y = pointer.ty; pointer.inside = true; }
    };
    const leave = () => { pointer.inside = false; };
    const press = (e: PointerEvent) => { rippleAt = place(e); pressed = performance.now(); };
    const resize = () => { led.write(canvas.clientWidth < 760 ? tall : wide); led.resize(); draw(performance.now()); };

    // Nothing is drawn while the wall is out of sight.
    const sight = new IntersectionObserver(([entry]) => {
      cancelAnimationFrame(frame);
      if (entry!.isIntersecting && !still) { last = performance.now(); frame = requestAnimationFrame(loop); }
    });
    const size = new ResizeObserver(resize);
    void document.fonts.load("800 100px 'Anek Latin Variable'").catch(() => {}).then(resize);
    size.observe(canvas);
    sight.observe(canvas);
    if (!still) {
      canvas.addEventListener('pointermove', move);
      canvas.addEventListener('pointerleave', leave);
      canvas.addEventListener('pointerdown', press);
    }
    return () => { cancelAnimationFrame(frame); size.disconnect(); sight.disconnect(); led.dispose(); canvas.remove(); };
  }, [wide, tall]);
  return <div ref={ref} className="wall" aria-hidden="true" />;
}
