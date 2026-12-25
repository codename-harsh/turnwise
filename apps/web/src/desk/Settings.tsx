import { useCallback, useEffect, useState, useSyncExternalStore, type FormEvent } from 'react';
import type { ClinicInfo, Desk } from '@turnwise/core';
import { api, type DeskIdentity } from '../lib/api.ts';
import { useLang } from '../lib/i18n.ts';
import { clock } from '../lib/ui.tsx';

interface Accuracy { samples: number; errorMinutes: number | null; simpleGuessErrorMinutes: number | null; insideRangePercent: number | null; calledTooEarlyPercent: number | null }
interface Stats {
  days: number; served: number; noShows: number; medianConsultMinutes: number | null;
  medianClinicWaitMinutes: number | null; clinicWaitSamples: number; first: Accuracy; near: Accuracy;
}
interface DeviceRow { id: string; lane: string; name: string }

export function Settings({ desk, identity, onChange }: { desk: Desk; identity: DeskIdentity; onChange: (i: DeskIdentity) => void }) {
  const { t } = useLang();
  const { clinic, device } = identity;
  const { state } = useSyncExternalStore(desk.subscribe, desk.getSnapshot);
  const [stats, setStats] = useState<Stats | null>(null);
  const [devices, setDevices] = useState<DeviceRow[]>([]);
  const [code, setCode] = useState<{ code: string; expiresAt: number } | null>(null);
  const [message, setMessage] = useState('');

  const attempt = useCallback(async (work: () => Promise<void>) => {
    setMessage('');
    try { await work(); } catch (e) { setMessage(navigator.onLine ? (e as Error).message : 'This page needs internet. The queue itself keeps working.'); }
  }, []);
  const loadDevices = useCallback(async () => setDevices(await api<DeviceRow[]>('/devices')), []);
  useEffect(() => { void attempt(async () => { setStats(await api<Stats>('/stats')); await loadDevices(); }); }, [attempt, loadDevices]);

  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void attempt(async () => {
      const updated = await api<ClinicInfo>('/clinic', { method: 'PUT', body: { name: String(form.get('name')).trim(), doctor: String(form.get('doctor')).trim(), averageMinutes: Number(form.get('minutes')) } });
      onChange({ ...identity, clinic: updated });
      setMessage('Saved.');
    });
  };

  return (
    <div className="settings">
      {message && <p className="error" role="status">{message}</p>}

      <section>
        <h2>Waiting room screen</h2>
        <p>Open this on a TV or an old tablet. It shows the current number and says it aloud.</p>
        <a className="button" href={`/tv/${clinic.id}`} target="_blank" rel="noreferrer">Open the screen</a>
      </section>

      <section>
        <h2>How good are the predictions?</h2>
        {stats && <StatsView stats={stats} />}
      </section>

      <section>
        <h2>Desks</h2>
        <ul className="devices">
          {devices.map((d) => (
            <li key={d.id}>
              <b>{d.lane}</b> {d.name}{d.id === device.id ? ' (this one)' : (
                <button onClick={() => void attempt(async () => { await api(`/devices/${d.id}`, { method: 'DELETE' }); await loadDevices(); })}>Remove</button>
              )}
            </li>
          ))}
        </ul>
        {code
          ? <p>On the other phone open <b>{location.host}/desk</b>, choose “I have a code” and type <span className="code">{code.code}</span> before {clock(code.expiresAt)}.</p>
          : <button onClick={() => void attempt(async () => setCode(await api('/pair-codes', { method: 'POST' })))}>Add another desk</button>}
      </section>

      <section>
        <h2>Clinic</h2>
        <form onSubmit={save}>
          <label>Clinic name<input name="name" defaultValue={clinic.name} required maxLength={80} /></label>
          <label>Doctor<input name="doctor" defaultValue={clinic.doctor} required maxLength={80} /></label>
          <label>Usual minutes per patient<input name="minutes" type="number" min={1} max={120} defaultValue={clinic.averageMinutes} required /></label>
          <button>Save</button>
        </form>
      </section>

      <section>
        <h2>End of the day</h2>
        <p>Patients still waiting will see that the clinic has closed. A new day starts by itself at 4 AM.</p>
        <button onClick={() => void desk.act({ type: state.closed ? 'reopen' : 'close' })}>{state.closed ? t('reopen') : t('closeDay')}</button>
      </section>
    </div>
  );
}

function StatsView({ stats }: { stats: Stats }) {
  const { first, near } = stats;
  if (stats.served === 0) return <p>No finished patients yet. Real numbers appear here after the first few.</p>;
  const rows: [string, string][] = [
    ['Patients seen', String(stats.served)],
    ['Did not come', String(stats.noShows)],
    ['Typical consultation', minutes(stats.medianConsultMinutes)],
    [`Typical wait inside the clinic (${stats.clinicWaitSamples})`, minutes(stats.medianClinicWaitMinutes)],
    [`Prediction error when the token is given (${first.samples})`, minutes(first.errorMinutes)],
    ['Same, with a plain average', minutes(first.simpleGuessErrorMinutes)],
    [`Prediction error with 5 or fewer ahead (${near.samples})`, minutes(near.errorMinutes)],
    ['Called inside the promised range', percent(near.insideRangePercent)],
    ['Called before the range (should stay near 10%)', percent(near.calledTooEarlyPercent)],
  ];
  return <><p>Measured from the last {stats.days} {stats.days === 1 ? 'day' : 'days'} of this clinic. The number in brackets is how many patients each result is based on.</p><dl>{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl></>;
}
const minutes = (n: number | null): string => (n === null ? 'No data' : `${n} min`);
const percent = (n: number | null): string => (n === null ? 'No data' : `${Math.round(n)}%`);
