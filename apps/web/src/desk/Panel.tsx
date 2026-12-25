import { useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { clock, predict, type Desk, type Token } from '@turnwise/core';
import { useLang, type Translate } from '../lib/i18n.ts';
import { Qr, Sheet, useNow } from '../lib/ui.tsx';

interface Props {
  desk: Desk;
  clinic: { name: string; averageMinutes: number };
  patientLink: (token: string) => string;
  /** The demo shows two desks side by side and needs less on each. */
  compact?: boolean;
}

/** Two taps this close together are one nervous finger, not two patients. */
const DOUBLE_TAP_MS = 1_200;
const AWAY_MINUTES = [10, 15, 30, 45, 60, 90];

export function Panel({ desk, clinic, patientLink, compact = false }: Props) {
  const { t } = useLang();
  const { state, history, online, pending, removed } = useSyncExternalStore(desk.subscribe, desk.getSnapshot);
  const now = useNow(5_000, desk.now);
  const [sheet, setSheet] = useState<{ kind: 'share'; token: string } | { kind: 'away' } | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const lastNext = useRef(0);

  const predictions = useMemo(() => predict(state, { now, history, averageMinutes: clinic.averageMinutes, runs: 200 }), [state, now, history, clinic.averageMinutes]);
  const token = (id: string): Token => state.tokens.get(id)!;
  const current = state.current ? token(state.current) : null;
  const next = state.queue[0] ? token(state.queue[0]) : null;
  const gone = [...state.tokens.values()].filter((x) => x.status === 'skipped' || x.status === 'left');
  const canUndo = state.applied.some((e) => e.device === state.applied.at(-1)?.device);

  const pressNext = () => {
    if (performance.now() - lastNext.current < DOUBLE_TAP_MS) return;
    lastNext.current = performance.now();
    navigator.vibrate?.(30);
    void desk.next();
  };
  const issue = async (urgent: boolean) => {
    const event = await desk.issue(urgent);
    if (event?.body.type === 'issue' && !compact) setSheet({ kind: 'share', token: event.body.token });
  };

  return (
    <section className={compact ? 'panel compact' : 'panel'}>
      <p className={online ? 'sync' : 'sync off'} role="status">
        <i />{removed ? t('removed') : online ? t('synced') : t('offline')}{pending > 0 && ` ${t('toSend', { n: pending })}`}
      </p>

      <div className="now">
        <p className="now-label">{current ? t('withDoctor') : state.pause ? t('awayUntil', { a: clock(state.pause.until) }) : t('noOne')}</p>
        <p className={current ? 'now-number' : 'now-number empty'} key={current?.id}>{current?.label ?? '–'}</p>
        {current && <p className="now-timer">{Math.max(0, Math.floor((now - current.calledAt!) / 60_000))} {t('minutes')}{state.pause && ` · ${t('awayUntil', { a: clock(state.pause.until) })}`}</p>}
      </div>

      {state.closed ? (
        <button className="next" onClick={() => void desk.act({ type: 'reopen' })}><b>{t('reopen')}</b><span>{t('dayClosed')}</span></button>
      ) : (
        <button className="next" onClick={pressNext} disabled={!next && !current}>
          <b>{next || !current ? t('next') : t('finish')}</b><span>{next ? t('callN', { n: next.label }) : t('nobody')}</span>
        </button>
      )}

      <div className="tools">
        <button onClick={() => current && void desk.act({ type: 'skip', token: current.id })} disabled={!current}>{t('noShow')}</button>
        <button onClick={() => void desk.undo()} disabled={!canUndo}>{t('undo')}</button>
        {state.pause
          ? <button className="on" onClick={() => void desk.act({ type: 'resume' })}>{t('back')}</button>
          : <button onClick={() => (compact ? void desk.act({ type: 'pause', minutes: 15 }) : setSheet({ kind: 'away' }))}>{t('breakLate')}</button>}
      </div>

      {!state.closed && (
        <div className="issue">
          <button onClick={() => void issue(false)}>{t('newToken')}</button>
          <button className="urgent" onClick={() => void issue(true)}>{t('urgent')}</button>
        </div>
      )}

      <h2 className="list-title">{t('waiting')} <span>{state.queue.length}</span></h2>
      {state.queue.length === 0 && !compact && <p className="muted">{t('emptyQueue')}</p>}
      <ol className="queue">
        {state.queue.slice(0, compact ? 4 : undefined).map((id) => {
          const x = token(id);
          return (
            <li key={id} className={open === id ? 'open' : undefined}>
              <button className="row" aria-expanded={open === id} onClick={() => setOpen(open === id ? null : id)}>
                <b>{x.label}</b>
                {x.urgent && <em>{t('urgent')}</em>}
                {x.arrivedAt !== undefined && <em className="here">{t('here')}</em>}
                <time>{clock(predictions.get(id)?.likely ?? now)}</time>
              </button>
              {open === id && (
                <div className="row-actions">
                  <button onClick={() => void desk.act({ type: 'call', token: id })}>{t('callNow')}</button>
                  {!compact && <button onClick={() => setSheet({ kind: 'share', token: id })}>{t('share')}</button>}
                  <button onClick={() => void desk.act({ type: 'skip', token: id })}>{t('noShow')}</button>
                </div>
              )}
            </li>
          );
        })}
      </ol>

      {gone.length > 0 && !compact && (
        <>
          <h2 className="list-title">{t('missedList')} <span>{gone.length}</span></h2>
          <ol className="queue">
            {gone.map((x) => (
              <li key={x.id}><div className="row"><b>{x.label}</b><button onClick={() => void desk.act({ type: 'return', token: x.id })}>{t('bringBack')}</button></div></li>
            ))}
          </ol>
        </>
      )}

      {sheet?.kind === 'share' && state.tokens.has(sheet.token) && (
        <ShareSheet token={token(sheet.token)} clinic={clinic} link={patientLink(sheet.token)} t={t} onClose={() => setSheet(null)} />
      )}
      {sheet?.kind === 'away' && (
        <Sheet title={t('howLong')} onClose={() => setSheet(null)}>
          <div className="choices">
            {AWAY_MINUTES.map((m) => <button key={m} onClick={() => { void desk.act({ type: 'pause', minutes: m }); setSheet(null); }}>{m} {t('minutes')}</button>)}
          </div>
        </Sheet>
      )}
    </section>
  );
}

function ShareSheet({ token, clinic, link, t, onClose }: { token: Token; clinic: Props['clinic']; link: string; t: Translate; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const message = t('waText', { c: clinic.name, n: token.label, u: link });
  return (
    <Sheet title={t('scan')} onClose={onClose}>
      <p className="share-number">{token.label}</p>
      <Qr value={link} label={link} />
      <div className="sheet-actions">
        <a className="button" href={`https://wa.me/?text=${encodeURIComponent(message)}`} target="_blank" rel="noreferrer">{t('whatsapp')}</a>
        <button onClick={() => void navigator.clipboard.writeText(link).then(() => setCopied(true), () => {})}>{copied ? t('copied') : t('copy')}</button>
        <button className="primary" onClick={onClose}>{t('closeSheet')}</button>
      </div>
    </Sheet>
  );
}
