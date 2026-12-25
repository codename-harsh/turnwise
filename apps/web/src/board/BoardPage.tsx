import { useEffect, useRef, useState } from 'react';
import type { BoardView } from '@turnwise/core';
import { useLive } from '../lib/api.ts';
import { clock, useNow } from '../lib/ui.tsx';
import './board.css';

export default function BoardPage({ clinic }: { clinic: string }) {
  const { data, connected } = useLive<BoardView>(`/board/${clinic}/live`);
  const [voice, setVoice] = useState(false);
  const now = useNow(1_000);
  const last = useRef<number | undefined>(undefined);
  const called = data?.nowServing;

  useEffect(() => {
    if (!data) return;
    const previous = last.current;
    last.current = called?.calledAt ?? 0;
    // Stay silent for the number that was already there when the screen opened.
    if (previous === undefined || !called || called.calledAt === previous) return;
    if (voice) announce(called.label);
  }, [data, called, voice]);

  // A TV must not fall asleep.
  useEffect(() => {
    const keep = () => void navigator.wakeLock?.request('screen').catch(() => {});
    keep();
    document.addEventListener('visibilitychange', keep);
    return () => document.removeEventListener('visibilitychange', keep);
  }, []);

  if (!data) return <main className="board"><p className="board-label">Connecting</p></main>;
  return (
    <main className="board">
      <header><p>{data.clinic.name}<span>{data.clinic.doctor}</span></p><time>{clock(now)}</time></header>
      <section>
        <p className="board-label">{data.closed ? 'Closed for today / आज के लिए बंद' : called ? 'Now with the doctor / अभी डॉक्टर के पास' : data.pausedUntil ? `Doctor expected at ${clock(data.pausedUntil)}` : 'Please wait / कृपया प्रतीक्षा करें'}</p>
        <p className="board-number" key={called?.calledAt}>{called?.label ?? '–'}</p>
      </section>
      <footer>
        <div><p className="board-label">Next / अगला</p><p className="board-next">{data.next.map((n) => <b key={n}>{n}</b>)}</p></div>
        {data.skipped.length > 0 && <div><p className="board-label">Missed, please see the desk / छूट गए</p><p className="board-next missed">{data.skipped.map((n) => <b key={n}>{n}</b>)}</p></div>}
      </footer>
      <button className="voice" aria-pressed={voice} onClick={() => { setVoice(!voice); if (!voice) announce(called?.label ?? ''); }}>{voice ? 'Voice is on' : 'Turn on voice'}</button>
      {!connected && <p className="board-off">No connection. Numbers may be old.</p>}
    </main>
  );
}

function announce(label: string): void {
  if (!('speechSynthesis' in window) || !label) return;
  speechSynthesis.cancel();
  for (const [lang, text] of [['hi-IN', `टोकन नंबर ${label}, कृपया अंदर आइए`], ['en-IN', `Token number ${label}, please come in`]] as const) {
    const line = new SpeechSynthesisUtterance(text);
    line.lang = lang;
    line.rate = 0.9;
    speechSynthesis.speak(line);
  }
}
