import { useEffect, useState } from 'react';
import type { PatientView } from '@turnwise/core';
import { api, useLive } from '../lib/api.ts';
import { saveFollowing } from '../lib/following.ts';
import { useLang } from '../lib/i18n.ts';
import { useNow } from '../lib/ui.tsx';
import { currentAlertState, staysLive, turnOffAlerts, turnOnAlerts } from './alerts.ts';
import { PatientScreen, type AlertState } from './PatientScreen.tsx';

const DEFAULT_TRAVEL = 20;

export default function PatientPage({ token }: { token: string }) {
  const { lang, t, toggle } = useLang();
  const { data, connected, missing } = useLive<PatientView>(`/t/${token}`);
  const [travel, setTravel] = useState(() => Number(read('turnwise-travel')) || DEFAULT_TRAVEL);
  const [alerts, setAlerts] = useState<AlertState>(() => currentAlertState(read('turnwise-alert') === token));
  const [failed, setFailed] = useState(false);
  // The phone's clock may be wrong, so the time comes from the server and only the seconds are counted here.
  const [offset, setOffset] = useState(0);
  useEffect(() => { if (data) setOffset(data.serverTime - Date.now()); }, [data]);
  const now = useNow(5_000) + offset;

  const label = data?.label, clinicName = data?.clinic.name, over = data?.status === 'done' || data?.status === 'left';
  useEffect(() => { if (label && clinicName) saveFollowing(over ? null : { link: token, label, clinic: clinicName }); }, [token, label, clinicName, over]);

  // On an iPhone the page must be on the Home Screen to get alerts, and has to open this token there.
  useEffect(() => {
    const link = document.querySelector<HTMLLinkElement>('link[rel=manifest]');
    const before = link?.getAttribute('href');
    link?.setAttribute('href', `/api/t/${token}/manifest.webmanifest`);
    return () => { if (before) link?.setAttribute('href', before); };
  }, [token]);

  const enable = async (minutes = travel) => {
    const result = await turnOnAlerts(token, minutes, lang);
    if (result === 'on') write('turnwise-alert', token);
    setAlerts(result);
  };
  const disable = async () => {
    try { await turnOffAlerts(token); write('turnwise-alert', ''); setAlerts('off'); } catch { setFailed(true); }
  };
  const changeTravel = (minutes: number) => {
    setTravel(minutes);
    write('turnwise-travel', String(minutes));
    if (alerts === 'on') void enable(minutes);
  };
  const act = async (action: 'arrive' | 'leave') => {
    setFailed(false);
    try { await api(`/t/${token}/action`, { body: { action } }); } catch { setFailed(true); }
  };

  return (
    <main className="patient-page">
      <button className="lang" onClick={toggle} lang={lang === 'en' ? 'hi' : 'en'}>{lang === 'en' ? 'हिन्दी' : 'English'}</button>
      {failed && <p className="note" role="alert">{t('tryAgain')}</p>}
      {data
        ? <PatientScreen {...{ view: data, now, lang, t, connected, travel, alerts, staysLive }} onTravel={changeTravel} onAction={(a) => void act(a)} onAlerts={(on) => void (on ? enable() : disable())} />
        : <div className="patient quiet" lang={lang}><div className="answer"><p className="big long">{missing ? t('unknown') : t('loading')}</p>{missing && <p className="help">{t('unknownHelp')}</p>}</div></div>}
    </main>
  );
}

function read(key: string): string | null { try { return localStorage.getItem(key); } catch { return null; } }
function write(key: string, value: string): void { try { localStorage.setItem(key, value); } catch { /* only a convenience */ } }
