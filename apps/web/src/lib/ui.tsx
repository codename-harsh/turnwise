import qrcode from 'qrcode-generator';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

const clockFormat = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' });
/** 6:40, without am/pm: a token is always for today. */
export const clock = (at: number): string => clockFormat.format(at).replace(/\s?[ap]\.?m\.?/i, '');
const FIVE = 5 * 60_000;
/** Rounded so the time on the phone does not wobble. Leaving is rounded early, never late. */
export const clockDown = (at: number): string => clock(Math.floor(at / FIVE) * FIVE);
export const clockUp = (at: number): string => clock(Math.ceil(at / FIVE) * FIVE);

export function useNow(everyMs: number, now: () => number = Date.now): number {
  const [value, set] = useState(now);
  useEffect(() => {
    const timer = setInterval(() => set(now()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs, now]);
  return value;
}

export function Qr({ value, label }: { value: string; label: string }) {
  const { path, size } = useMemo(() => {
    const qr = qrcode(0, 'M');
    qr.addData(value);
    qr.make();
    const n = qr.getModuleCount();
    let d = '';
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (qr.isDark(y, x)) d += `M${x + 3} ${y + 3}h1v1h-1z`;
    return { path: d, size: n + 6 };
  }, [value]);
  return <svg className="qr" viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label} shapeRendering="crispEdges"><rect width={size} height={size} fill="#fff" /><path d={path} fill="#000" /></svg>;
}

/** Uses the native dialog: focus stays inside and Escape closes it. */
export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return (
    <dialog ref={ref} className="sheet" aria-label={title} onClose={onClose} onClick={(e) => { if (e.target === ref.current) ref.current?.close(); }}>
      <div className="sheet-body"><h2>{title}</h2>{children}</div>
    </dialog>
  );
}

export function Logo() {
  return <span className="logo">Turnwise</span>;
}
