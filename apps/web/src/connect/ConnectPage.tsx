import { useEffect, useState, type FormEvent } from 'react';
import { Link, useLocation } from 'wouter';
import { clockUp, waitText, type BoardView } from '@turnwise/core';
import { api, ApiError, useLive } from '../lib/api.ts';
import { readFollowing } from '../lib/following.ts';
import { useLang } from '../lib/i18n.ts';
import { Logo } from '../lib/ui.tsx';
import './connect.css';

/** From the poster to the live number in two steps: the clinic, then the token. */
export default function ConnectPage({ code }: { code: string | undefined }) {
  const { lang, t, toggle } = useLang();
  const [clinic, setClinic] = useState<{ id: string; name: string } | null>(null);
  const [error, setError] = useState('');
  const [following] = useState(readFollowing);

  useEffect(() => {
    if (!code) return;
    api<{ id: string; name: string }>(`/join/${encodeURIComponent(code)}`).then(setClinic)
      .catch((e) => setError(e instanceof ApiError && e.status === 404 ? 'noClinic' : 'tryAgain'));
  }, [code]);

  return (
    <main className="connect" lang={lang}>
      <header><Link href="/" aria-label="Turnwise"><Logo /></Link><button className="lang" onClick={toggle} lang={lang === 'en' ? 'hi' : 'en'}>{lang === 'en' ? 'हिन्दी' : 'English'}</button></header>
      {following && <Link className="button wide" href={`/t/${following.link}`}>{t('backTo', { n: following.label })}, {following.clinic}</Link>}
      {clinic ? <Clinic id={clinic.id} /> : code && !error ? <ClinicSkeleton label={t('loading')} /> : <CodeForm error={error && t(error as 'noClinic' | 'tryAgain')} />}
    </main>
  );
}

function CodeForm({ error }: { error: string }) {
  const { t } = useLang();
  const [, go] = useLocation();
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    go(`/c/${String(new FormData(event.currentTarget).get('code')).trim().toUpperCase()}`);
  };
  return (
    <form onSubmit={submit}>
      <h1>{t('connectTitle')}</h1>
      <p>{t('connectHelp')}</p>
      {error && <p className="error" role="alert">{error}</p>}
      <label>{t('code')}<input name="code" className="code-input" required pattern="\s*[A-Za-z]{5}\s*" maxLength={7} autoComplete="off" autoCapitalize="characters" spellCheck={false} autoFocus /></label>
      <button className="primary wide">{t('connect')}</button>
    </form>
  );
}

function Clinic({ id }: { id: string }) {
  const { lang, t } = useLang();
  const [, go] = useLocation();
  const { data, connected } = useLive<BoardView>(`/board/${id}`);
  const [chosen, setChosen] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  if (!data) return <ClinicSkeleton label={t('loading')} />;
  const many = data.queues.length > 1;
  const queue = many ? data.queues.find((q) => q.id === chosen) : data.queues[0];

  const follow = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const number = String(new FormData(event.currentTarget).get('number'));
    setBusy(true);
    setError('');
    try {
      const { link } = await api<{ link: string }>('/follow', { body: { queue: queue!.id, number } });
      go(`/t/${link}`);
    } catch (e) {
      const status = e instanceof ApiError ? e.status : 0;
      setError(t(status === 404 ? 'noNumber' : status === 409 ? 'finished' : 'tryAgain'));
      setBusy(false);
    }
  };

  return (
    <>
      <h1>{data.clinic}</h1>
      {!connected && <p className="note">{t('lost')}</p>}
      {many && !queue && <p>{t('chooseDoctor')}</p>}
      <ul className="lines">
        {data.queues.map((q) => {
          const inside = (
            <>
              <span className="who">{q.doctor}</span>
              <span className="serving"><small>{t('now')}</small><b key={q.nowServing?.label}>{q.nowServing?.label ?? '–'}</b></span>
              <span className="about">{q.closed ? t('dayClosed') : q.pausedUntil !== null ? t('doctorBack', { a: clockUp(q.pausedUntil) }) : <>{t('waitingN', { n: q.waiting })}<br />{t('comeNow', { n: waitText(q.waitMs, lang) })}</>}</span>
            </>
          );
          return <li key={q.id}>{many ? <button aria-pressed={q.id === chosen} onClick={() => setChosen(q.id)}>{inside}</button> : <div>{inside}</div>}</li>;
        })}
      </ul>
      {queue && (
        <form onSubmit={(e) => void follow(e)} key={queue.id}>
          <label>{t('yourNumber')}<input name="number" className="code-input" required maxLength={8} autoComplete="off" autoCapitalize="characters" inputMode={/^\d*$/.test(queue.next.join('')) ? 'numeric' : 'text'} /></label>
          {error && <p className="error" role="alert">{error}</p>}
          <button className="primary wide" disabled={busy}>{t('follow')}</button>
          <p className="muted">{t('noToken')}</p>
        </form>
      )}
      <Link className="plain" href="/c">{t('otherClinic')}</Link>
    </>
  );
}

function ClinicSkeleton({ label }: { label: string }) {
  return <div className="skeleton" role="status" aria-label={label}><i style={{ width: '70%', height: 58, marginTop: 12 }} /><i style={{ height: 118 }} /><i style={{ height: 104 }} /><i style={{ height: 50 }} /></div>;
}
