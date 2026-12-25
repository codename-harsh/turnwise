import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Desk, type ClinicInfo, type QueueInfo } from '@turnwise/core';
import { syncTransport, type DeskIdentity } from '../lib/api.ts';
import { useLang } from '../lib/i18n.ts';
import { forgetDesk, IndexedDbStorage, loadIdentity, onOtherTabChange, saveIdentity } from '../lib/storage.ts';
import { Logo } from '../lib/ui.tsx';
import { Panel } from './Panel.tsx';
import { Settings } from './Settings.tsx';
import { Welcome } from './Welcome.tsx';
import './desk.css';

const HEARTBEAT_MS = 20_000;

export default function DeskPage() {
  const [identity, setIdentity] = useState<DeskIdentity | null | undefined>();
  useEffect(() => { void loadIdentity().then((i) => setIdentity(i ?? null)); }, []);
  const save = (i: DeskIdentity) => { void saveIdentity(i); setIdentity(i); };
  if (identity === undefined) return null;
  if (identity === null) return <Welcome onReady={save} />;
  return (
    <DeskScreen
      key={identity.device.id}
      identity={identity}
      onClinic={(clinic) => setIdentity((old) => {
        if (!old || JSON.stringify(old.clinic) === JSON.stringify(clinic)) return old;
        const next = { ...old, clinic };
        void saveIdentity(next);
        return next;
      })}
      onForget={() => void forgetDesk().then(() => setIdentity(null))}
    />
  );
}

function DeskScreen({ identity, onClinic, onForget }: { identity: DeskIdentity; onClinic: (clinic: ClinicInfo) => void; onForget: () => void }) {
  const { clinic, device } = identity;
  const { lang, t, toggle } = useLang();
  const [tab, setTab] = useState<'desk' | 'setup'>('desk');
  const [chosen, setChosen] = useState(() => read('turnwise-doctor'));
  const [transport] = useState(() => syncTransport(onClinic));
  const [storage] = useState(() => new IndexedDbStorage());
  const queue = clinic.queues.find((q) => q.id === chosen) ?? clinic.queues[0]!;
  const ids = clinic.queues.map((q) => q.id).join();

  // Every doctor's queue stays in sync, not only the one on the screen, so all of them work offline.
  const desks = useMemo(
    () => new Map(ids.split(',').map((id) => [id, new Desk({ id: device.id, lane: device.lane, queueId: id }, storage, transport)])),
    [ids, device.id, device.lane, storage, transport]);

  useEffect(() => {
    const all = [...desks.values()];
    const refresh = () => all.forEach((d) => void d.reload().then(d.sync));
    all.forEach((d) => void d.start());
    // The beat also tells patients that this desk is online, and moves to a new day after 4 AM.
    const beat = setInterval(refresh, HEARTBEAT_MS);
    const wake = () => { if (!document.hidden) refresh(); };
    const offTab = onOtherTabChange(() => all.forEach((d) => void d.reload()));
    let source = new EventSource('/api/live');
    const listen = () => { source.onmessage = () => all.forEach((d) => void d.sync()); };
    listen();
    const reopen = setInterval(() => { if (source.readyState === EventSource.CLOSED && navigator.onLine) { source = new EventSource('/api/live'); listen(); } }, HEARTBEAT_MS);
    addEventListener('online', wake);
    document.addEventListener('visibilitychange', wake);
    return () => {
      all.forEach((d) => d.stop());
      clearInterval(beat); clearInterval(reopen); offTab(); source.close();
      removeEventListener('online', wake);
      document.removeEventListener('visibilitychange', wake);
    };
  }, [desks]);

  const desk = desks.get(queue.id)!;
  const { removed } = useSyncExternalStore(desk.subscribe, desk.getSnapshot);
  const choose = (id: string) => { setChosen(id); write('turnwise-doctor', id); };

  return (
    <main className="desk" lang={lang}>
      <header className="bar">
        <Logo />
        <nav>
          <button aria-pressed={tab === 'desk'} onClick={() => setTab('desk')}>{t('desk')}</button>
          <button aria-pressed={tab === 'setup'} onClick={() => setTab('setup')}>{t('setup')}</button>
          <button className="lang" onClick={toggle} lang={lang === 'en' ? 'hi' : 'en'}>{lang === 'en' ? 'हिन्दी' : 'English'}</button>
        </nav>
      </header>
      {clinic.queues.length === 1
        ? <p className="clinic-name">{clinic.name}, {queue.doctor}</p>
        : (
          <div className="doctors" role="group" aria-label={t('doctors')}>
            {clinic.queues.map((q) => <DoctorTab key={q.id} queue={q} desk={desks.get(q.id)!} active={q.id === queue.id} onChoose={() => choose(q.id)} />)}
          </div>
        )}
      {removed && <button className="primary wide" onClick={onForget}>Connect again</button>}
      {tab === 'desk'
        ? <Panel key={queue.id} desk={desk} clinic={{ name: clinic.name, averageMinutes: queue.averageMinutes }} patientLink={(id) => `${location.origin}/t/${id}`} />
        : <Settings desk={desk} queue={queue} identity={identity} onClinic={onClinic} onForget={onForget} />}
    </main>
  );
}

function DoctorTab({ queue, desk, active, onChoose }: { queue: QueueInfo; desk: Desk; active: boolean; onChoose: () => void }) {
  const { state } = useSyncExternalStore(desk.subscribe, desk.getSnapshot);
  return <button aria-pressed={active} onClick={onChoose}>{queue.doctor} <small>{state.queue.length}</small></button>;
}

function read(key: string): string | null { try { return localStorage.getItem(key); } catch { return null; } }
function write(key: string, value: string): void { try { localStorage.setItem(key, value); } catch { /* only a convenience */ } }
