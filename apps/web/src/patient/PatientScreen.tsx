import { useState } from 'react';
import { leaveAt, type PatientView } from '@turnwise/core';
import type { Key, Lang, Translate } from '../lib/i18n.ts';
import { clockDown, clockUp } from '../lib/ui.tsx';
import './patient.css';

export type AlertState = 'off' | 'on' | 'blocked' | 'unsupported' | 'install' | 'failed';
interface Props {
  view: PatientView;
  now: number;
  lang: Lang;
  t: Translate;
  connected: boolean;
  travel: number;
  onTravel: (minutes: number) => void;
  onAction: (action: 'arrive' | 'leave') => void;
  alerts: AlertState;
  onAlerts?: () => void;
}

const TRAVEL = [5, 10, 20, 30, 45, 60];
const STALE_MS = 90_000;
const ALERT_TEXT: Record<Exclude<AlertState, 'off'>, Key> = { on: 'alertsOn', blocked: 'alertsBlocked', unsupported: 'alertsNone', install: 'alertsInstall', failed: 'alertsFailed' };

/** One question decides what is biggest on the screen: what should this patient do right now? */
function headline(view: PatientView, now: number, travel: number, t: Translate): { big: string; lead?: string; help?: string; tone: 'calm' | 'go' | 'quiet' } {
  if (view.status === 'serving') return { big: t('yourTurn'), help: t('goIn'), tone: 'go' };
  if (view.status === 'done') return { big: t('done'), help: t('doneHelp'), tone: 'quiet' };
  if (view.closed) return { big: t('closed'), help: t('closedHelp'), tone: 'quiet' };
  if (view.status === 'skipped') return { big: t('missed'), help: t('missedHelp'), tone: 'quiet' };
  if (view.status === 'left') return { big: t('left'), help: t('leftHelp'), tone: 'quiet' };
  const p = view.prediction;
  if (!p) return { big: t('loading'), tone: 'quiet' };
  const range = t('turnBetween', { a: clockDown(Math.max(p.early, now)), b: clockUp(p.late) });
  if (view.arrived) return p.ahead <= 1 ? { big: t('almost'), help: t('stayClose'), tone: 'go' } : { big: t('atClinic'), help: `${t('sitTight')} ${range}`, tone: 'calm' };
  const leave = leaveAt(p, travel);
  if (now >= leave) return { big: t('leaveNow'), help: range, tone: 'go' };
  return { lead: t('leaveAt'), big: clockDown(leave), help: range, tone: 'calm' };
}

export function PatientScreen({ view, now, lang, t, connected, travel, onTravel, onAction, alerts, onAlerts }: Props) {
  const [asking, setAsking] = useState(false);
  const h = headline(view, now, travel, t);
  const waiting = view.status === 'waiting' && !view.closed;
  const ahead = view.prediction?.ahead ?? 0;
  const offlineMinutes = view.deskSeenAt === null || now - view.deskSeenAt < STALE_MS ? 0 : Math.round((now - view.deskSeenAt) / 60_000);

  return (
    <div className={`patient ${h.tone}`} lang={lang}>
      <p className="where">{view.clinic.name}<span>{view.clinic.doctor}</span></p>

      <div className="answer" aria-live="polite">
        {h.lead && <p className="lead">{h.lead}</p>}
        <p className={h.big.length > 9 ? 'big long' : 'big'} key={h.big}>{h.big}</p>
        {h.help && <p className="help">{h.help}</p>}
      </div>

      {!connected && <p className="note">{t('lost')}</p>}
      {connected && waiting && offlineMinutes > 0 && <p className="note">{t('stale', { n: offlineMinutes })}</p>}
      {waiting && view.pausedUntil !== null && <p className="note">{t('doctorBack', { a: clockUp(view.pausedUntil) })}</p>}

      {(waiting || view.status === 'serving') && (
        <>
          <div className="line" aria-hidden="true">{Array.from({ length: Math.min(ahead, 40) }, (_, i) => <i key={i} />)}<i className="me" /></div>
          <dl className="numbers">
            <div><dt>{t('now')}</dt><dd key={view.nowServing}>{view.nowServing ?? '–'}</dd></div>
            <div><dt>{t('ahead')}</dt><dd key={ahead}>{ahead}</dd></div>
            <div className="mine"><dt>{t('you')}</dt><dd>{view.label}</dd></div>
          </dl>
        </>
      )}

      {waiting && !view.arrived && (
        <>
          <fieldset>
            <legend>{t('travel')}</legend>
            <div className="travel">
              {TRAVEL.map((m) => <button key={m} aria-pressed={travel === m} onClick={() => onTravel(m)}>{m} <small>{t('minutes')}</small></button>)}
            </div>
          </fieldset>
          {onAlerts && (alerts === 'off' || alerts === 'failed') && <button className="primary wide" onClick={onAlerts}>{t('alertMe')}</button>}
          {alerts !== 'off' && <p className="alert-state" role="status">{t(ALERT_TEXT[alerts])}</p>}
          <button className="wide" onClick={() => onAction('arrive')}>{t('reached')}</button>
          {asking
            ? <div className="ask"><p>{t('cancelSure')}</p><button onClick={() => { setAsking(false); onAction('leave'); }}>{t('yesCancel')}</button><button onClick={() => setAsking(false)}>{t('keep')}</button></div>
            : <button className="plain" onClick={() => setAsking(true)}>{t('cancel')}</button>}
        </>
      )}
      {waiting && <p className="worse">{t('worse')}</p>}
    </div>
  );
}
