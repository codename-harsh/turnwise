import { useEffect, useState, useSyncExternalStore } from 'react';
import { Desk } from '@turnwise/core';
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
  return <DeskScreen key={identity.device.id} identity={identity} onChange={save} onForget={() => void forgetDesk().then(() => setIdentity(null))} />;
}

function DeskScreen({ identity, onChange, onForget }: { identity: DeskIdentity; onChange: (i: DeskIdentity) => void; onForget: () => void }) {
  const { clinic, device } = identity;
  const { lang, t, toggle } = useLang();
  const [desk] = useState(() => new Desk(device, new IndexedDbStorage(), syncTransport));
  const { session, removed } = useSyncExternalStore(desk.subscribe, desk.getSnapshot);
  const [tab, setTab] = useState<'desk' | 'setup'>('desk');

  useEffect(() => {
    void desk.start();
    // The beat also tells patients that this desk is online, and moves to a new day after 4 AM.
    const beat = setInterval(() => void desk.reload().then(desk.sync), HEARTBEAT_MS);
    const wake = () => { if (!document.hidden) void desk.reload().then(desk.sync); };
    const offTab = onOtherTabChange(() => void desk.reload());
    addEventListener('online', wake);
    document.addEventListener('visibilitychange', wake);
    return () => {
      desk.stop(); clearInterval(beat); offTab();
      removeEventListener('online', wake);
      document.removeEventListener('visibilitychange', wake);
    };
  }, [desk]);

  useEffect(() => {
    const source = new EventSource('/api/live');
    source.onmessage = () => void desk.sync();
    return () => source.close();
  }, [desk, session]);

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
      <p className="clinic-name">{clinic.name}, {clinic.doctor}</p>
      {removed && <button className="primary wide" onClick={onForget}>Connect again</button>}
      {tab === 'desk'
        ? <Panel desk={desk} clinic={clinic} patientLink={(id) => `${location.origin}/t/${id}`} />
        : <Settings desk={desk} identity={identity} onChange={onChange} />}
    </main>
  );
}
