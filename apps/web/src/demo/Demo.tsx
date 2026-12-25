import { useEffect, useState, useSyncExternalStore } from 'react';
import {
  buildQueue, clinicDay, Desk, HybridClock, MemoryStorage, patientView, predict, sessionId, statusLine,
  type EventBody, type QueueEvent, type Transport,
} from '@turnwise/core';
import { Panel } from '../desk/Panel.tsx';
import { PageLink } from '../led/PageLink.tsx';
import { useLang } from '../lib/i18n.ts';
import { Logo, useNow } from '../lib/ui.tsx';
import { Notice } from '../patient/Notice.tsx';
import { PatientScreen } from '../patient/PatientScreen.tsx';
import '../desk/desk.css';
import './demo.css';

const MIN = 60_000;
const QUEUE = 'demo';
const CLINIC = { name: 'Sample Clinic', doctor: 'Dr Sample', averageMinutes: 6 };
const YOU = 'demo-token-18';
const PAST_MINUTES = [7, 4, 9, 5, 6, 11, 3, 6, 8, 5, 7];

/** The demo's server: the same append-only log, in this browser tab. The desks are the real ones. */
function createDemo() {
  const log = seed();
  const listeners = new Set<() => void>();
  let version = 0;
  const changed = () => { version++; listeners.forEach((l) => l()); };
  const clock = new HybridClock('server');

  const connect = (id: string, lane: string) => {
    const link = { online: true };
    const transport: Transport = async ({ cursor, events }) => {
      await new Promise((r) => setTimeout(r, 120));
      if (!link.online) throw new Error('offline');
      const fresh = events.filter((e) => !log.some((x) => x.id === e.id));
      if (fresh.length > 0) { log.push(...fresh); changed(); }
      return { events: log.slice(cursor), cursor: log.length, serverTime: Date.now(), history: [] };
    };
    // Both desks start with the queue already on the phone, so they can go offline at once.
    const storage = new MemoryStorage();
    storage.sessions.set(sessionId(QUEUE, clinicDay(Date.now())), { events: [...log], pending: [], cursor: log.length });
    const desk = new Desk({ id, lane, queueId: QUEUE }, storage, transport);
    listeners.add(() => { if (link.online) void desk.sync(); });
    return { desk, setOnline(online: boolean) { link.online = online; void desk.sync(); } };
  };
  return {
    a: connect('desk-a', 'A'), b: connect('desk-b', 'B'), log,
    subscribe: (l: () => void) => { listeners.add(l); return () => listeners.delete(l); },
    version: () => version,
    act(body: EventBody) {
      for (const e of log) clock.observe(e.hlc);
      const at = Date.now();
      log.push({ id: `server-${log.length}`, device: 'server', hlc: clock.tick(at), at, body });
      changed();
    },
  };
}

function seed(): QueueEvent[] {
  const clock = new HybridClock('seed');
  const events: QueueEvent[] = [];
  const add = (at: number, body: EventBody) => events.push({ id: `seed-${events.length}`, device: 'seed', hlc: clock.tick(at), at, body });
  const token = (n: number) => `demo-token-${n}`;
  let at = Date.now() - (PAST_MINUTES.reduce((a, b) => a + b, 0) + 2) * MIN;
  for (let n = 1; n <= 24; n++) add(at - (30 - n) * 1_000, { type: 'issue', token: token(n), lane: 'A', n });
  PAST_MINUTES.forEach((m, i) => { add(at, { type: 'call', token: token(i + 1) }); at += m * MIN; });
  add(at, { type: 'call', token: token(PAST_MINUTES.length + 1) });
  return events;
}

export default function Demo() {
  const { lang, t, toggle } = useLang();
  const [demo, setDemo] = useState(createDemo);
  const [online, setOnline] = useState({ a: true, b: true });
  const [travel, setTravel] = useState(10);
  const now = useNow(2_000);
  useSyncExternalStore(demo.subscribe, demo.version);

  useEffect(() => {
    void demo.a.desk.start(); void demo.b.desk.start();
    return () => { demo.a.desk.stop(); demo.b.desk.stop(); };
  }, [demo]);

  const state = buildQueue(demo.log);
  const view = patientView(state, predict(state, { now, averageMinutes: CLINIC.averageMinutes }), YOU, { name: CLINIC.name, doctor: CLINIC.doctor }, now, now)!;
  const line = statusLine(view, travel, lang, now);
  const flip = (key: 'a' | 'b') => { const value = !online[key]; setOnline({ ...online, [key]: value }); demo[key].setOnline(value); };
  const reset = () => { setOnline({ a: true, b: true }); setDemo(createDemo()); };

  return (
    <main className="demo">
      <header className="demo-head">
        <PageLink href="/" aria-label="Turnwise"><Logo /></PageLink>
        <h1>Press Next. Watch the patient’s phone.</h1>
        <p>Then try to break it: turn the internet off on both desks, press Next on each, and turn it back on. The queue moves by one patient, not two.</p>
        <div className="demo-tools"><button onClick={reset}>Start over</button><button onClick={toggle} lang={lang === 'en' ? 'hi' : 'en'}>{lang === 'en' ? 'हिन्दी' : 'English'}</button></div>
      </header>
      {/* On a small screen the patient is far below the desks, so the notification stays in sight. */}
      {line && <div className="pinned-top" aria-hidden="true"><Notice line={line} /></div>}
      <div className="demo-stage">
        {(['a', 'b'] as const).map((key) => (
          <article key={key} className="device">
            <h2>{key === 'a' ? 'Reception' : "Doctor's phone"}
              <button role="switch" aria-checked={online[key]} onClick={() => flip(key)}>Internet {online[key] ? 'on' : 'off'}</button>
            </h2>
            <Panel desk={demo[key].desk} clinic={CLINIC} patientLink={() => ''} compact />
          </article>
        ))}
        <article className="device phone">
          <h2>Patient 18, at home</h2>
          {line && <div className="pinned"><Notice line={line} /><p>Stays at the top of the phone, also with this page closed</p></div>}
          <PatientScreen {...{ view, now, lang, t, travel }} connected alerts="off" onTravel={setTravel} onAction={(type) => demo.act({ type, token: YOU })} />
        </article>
      </div>
      <p className="demo-note">Sample clinic with invented patients. Nothing here is sent anywhere.</p>
    </main>
  );
}
