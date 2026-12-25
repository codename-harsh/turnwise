import { useEffect, useRef, useState } from 'react';
import { clock, type BoardView, type QueueBoard } from '@turnwise/core';
import { useLive } from '../lib/api.ts';
import { Qr, useNow } from '../lib/ui.tsx';
import './board.css';

export default function BoardPage({ clinic }: { clinic: string }) {
  const { data, connected, missing } = useLive<BoardView>(`/board/${clinic}`);
  const [voice, setVoice] = useState(false);
  const now = useNow(1_000);
  const last = useRef<Map<string, number> | null>(null);

  useEffect(() => {
    if (!data) return;
    const previous = last.current;
    last.current = new Map(data.queues.map((q) => [q.id, q.nowServing?.calledAt ?? 0]));
    // Stay silent for numbers that were already there when the screen opened.
    if (!previous || !voice) return;
    for (const q of data.queues) {
      if (q.nowServing && q.nowServing.calledAt !== previous.get(q.id)) announce(q.nowServing.label, data.queues.length > 1 ? q.doctor : '');
    }
  }, [data, voice]);

  // A TV must not fall asleep.
  useEffect(() => {
    const keep = () => void navigator.wakeLock?.request('screen').catch(() => {});
    keep();
    document.addEventListener('visibilitychange', keep);
    return () => document.removeEventListener('visibilitychange', keep);
  }, []);

  if (!data) return <main className="board"><p className="board-label">{missing ? 'This clinic was not found.' : 'Connecting'}</p></main>;
  const many = data.queues.length > 1;
  return (
    <main className={many ? 'board many' : 'board'}>
      <header><p>{data.clinic}{!many && <span>{data.queues[0]?.doctor}</span>}</p><div className="board-join"><p>Follow on your phone<br /><span lang="hi">फ़ोन पर देखें</span></p><Qr value={`${location.origin}/c/${data.code}`} label="Scan to follow the queue on your phone" /><time>{clock(now)}</time></div></header>
      {many ? <div className="board-grid">{data.queues.map((q, i) => <article key={i}><h2>{q.doctor}</h2><Line queue={q} /></article>)}</div> : data.queues[0] && <Line queue={data.queues[0]} />}
      <button className="voice" aria-pressed={voice} onClick={() => { setVoice(!voice); if (!voice) announce(data.queues[0]?.nowServing?.label ?? '1', ''); }}>{voice ? 'Voice is on' : 'Turn on voice'}</button>
      {!connected && <p className="board-off">No connection. Numbers may be old.</p>}
    </main>
  );
}

function Line({ queue }: { queue: QueueBoard }) {
  const called = queue.nowServing;
  return (
    <>
      <section>
        <p className="board-label">{queue.closed ? 'Closed for today / आज के लिए बंद' : called ? 'Now with the doctor / अभी डॉक्टर के पास' : queue.pausedUntil ? `Doctor expected at ${clock(queue.pausedUntil)}` : 'Please wait / कृपया प्रतीक्षा करें'}</p>
        <p className="board-number" key={called?.calledAt}>{called?.label ?? '–'}</p>
      </section>
      <footer>
        <div><p className="board-label">Next / अगला</p>{queue.next.length > 0 ? <p className="board-next">{queue.next.map((n) => <b key={n}>{n}</b>)}</p> : <p className="board-none">No one / कोई नहीं</p>}</div>
        {queue.skipped.length > 0 && <div><p className="board-label">Missed, please see the desk / छूट गए</p><p className="board-next missed">{queue.skipped.map((n) => <b key={n}>{n}</b>)}</p></div>}
      </footer>
    </>
  );
}

function announce(label: string, doctor: string): void {
  if (!('speechSynthesis' in window)) return;
  for (const [lang, text] of [
    ['hi-IN', `टोकन नंबर ${label}, ${doctor ? `${doctor} के पास` : 'कृपया अंदर'} आइए`],
    ['en-IN', `Token number ${label}, please come in${doctor ? ` to ${doctor}` : ''}`],
  ] as const) {
    const line = new SpeechSynthesisUtterance(text);
    line.lang = lang;
    line.rate = 0.9;
    speechSynthesis.speak(line);
  }
}
