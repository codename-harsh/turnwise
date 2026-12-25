import { useCallback, useEffect, useState, useSyncExternalStore, type FormEvent } from 'react';
import { clock, type ClinicInfo, type Desk, type QueueInfo } from '@turnwise/core';
import { api, type DeskIdentity } from '../lib/api.ts';
import { useLang } from '../lib/i18n.ts';
import { Qr } from '../lib/ui.tsx';

interface Accuracy { samples: number; errorMinutes: number | null; simpleGuessErrorMinutes: number | null; insideRangePercent: number | null; calledTooEarlyPercent: number | null }
interface Stats {
  days: number; served: number; noShows: number; medianConsultMinutes: number | null;
  medianClinicWaitMinutes: number | null; clinicWaitSamples: number; first: Accuracy; near: Accuracy;
}
interface DeviceRow { id: string; lane: string; name: string; role: 'owner' | 'desk' }
interface Props { desk: Desk; queue: QueueInfo; identity: DeskIdentity; onClinic: (clinic: ClinicInfo) => void; onForget: () => void }

export function Settings({ desk, queue, identity, onClinic, onForget }: Props) {
  const { t } = useLang();
  const { clinic, device } = identity;
  // The server decides. This only hides buttons that would be refused.
  const owner = device.role !== 'desk';
  const { state } = useSyncExternalStore(desk.subscribe, desk.getSnapshot);
  const [stats, setStats] = useState<Stats | null>(null);
  const [devices, setDevices] = useState<DeviceRow[]>([]);
  const [code, setCode] = useState<{ code: string; expiresAt: number } | null>(null);
  const [adding, setAdding] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [message, setMessage] = useState('');

  const attempt = useCallback(async (work: () => Promise<void>) => {
    setMessage('');
    try { await work(); } catch (e) { setMessage(navigator.onLine ? (e as Error).message : 'This page needs internet. The queue itself keeps working.'); }
  }, []);
  const loadDevices = useCallback(async () => setDevices(await api<DeviceRow[]>('/devices')), []);
  useEffect(() => { if (owner) void attempt(loadDevices); }, [attempt, loadDevices, owner]);
  useEffect(() => { setStats(null); void attempt(async () => setStats(await api<Stats>(`/stats/${queue.id}`))); }, [attempt, queue.id]);

  const doctorFrom = (form: FormData) => ({ doctor: String(form.get('doctor')).trim(), averageMinutes: Number(form.get('minutes')) });
  const submit = (work: (form: FormData) => Promise<ClinicInfo>, done: string) => (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void attempt(async () => { onClinic(await work(form)); setAdding(false); setMessage(done); });
  };

  return (
    <div className="settings">
      {message && <p className="error" role="status">{message}</p>}

      <section>
        <h2>Let patients connect</h2>
        <p>Put this QR at the reception desk. A patient scans it, types the token number, and sees the queue live. Without a camera, the code <span className="join-code">{clinic.code}</span> works on {location.host}/c.</p>
        <Qr value={`${location.origin}/c/${clinic.code}`} label="QR code for patients" />
        <a className="button primary" href={`/c/${clinic.code}/poster`} target="_blank" rel="noreferrer">Print the poster</a>
      </section>

      <section>
        <h2>Waiting room screen</h2>
        <p>Open this on a TV or an old tablet. It shows every doctor's current number and says it aloud.</p>
        <a className="button" href={`/tv/${clinic.id}`} target="_blank" rel="noreferrer">Open the screen</a>
      </section>

      <section>
        <h2>How good are the predictions?</h2>
        <p>For {queue.doctor}.</p>
        {stats ? <StatsView stats={stats} /> : !message && <div className="skeleton" aria-hidden="true">{Array.from({ length: 5 }, (_, i) => <i key={i} />)}</div>}
      </section>

      {owner ? (
        <>
          <section>
            <h2>Doctors</h2>
            <p>Each doctor has a separate line. Patients see only their own.</p>
            <form key={queue.id} onSubmit={submit((form) => api(`/doctors/${queue.id}`, { method: 'PUT', body: doctorFrom(form) }), 'Saved.')}>
              <DoctorFields queue={queue} />
              <div className="pair">
                <button>Save</button>
                {clinic.queues.length > 1 && <button type="button" onClick={() => void attempt(async () => onClinic(await api(`/doctors/${queue.id}`, { method: 'DELETE' })))}>Remove</button>}
              </div>
            </form>
            {adding
              ? <form onSubmit={submit((form) => api('/doctors', { body: doctorFrom(form) }), 'Doctor added.')}><DoctorFields /><button className="primary">Add this doctor</button></form>
              : <button onClick={() => setAdding(true)}>Add another doctor</button>}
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
            <h2>Clinic name</h2>
            <form onSubmit={submit((form) => api('/clinic', { method: 'PUT', body: { name: String(form.get('name')).trim() } }), 'Saved.')}>
              <label>Name<input name="name" defaultValue={clinic.name} required maxLength={80} /></label>
              <button>Save</button>
            </form>
          </section>
        </>
      ) : (
        <section>
          <h2>Doctors, desks and clinic name</h2>
          <p>These are changed on the main desk. This phone joined with a code, so it runs the queue only. To manage the clinic here, disconnect and connect again with the recovery key.</p>
        </section>
      )}

      <section>
        <h2>End of the day</h2>
        <p>Patients still waiting for {queue.doctor} will see that the clinic has closed. A new day starts by itself at 4 AM.</p>
        <button onClick={() => void desk.act({ type: state.closed ? 'reopen' : 'close' })}>{state.closed ? t('reopen') : t('closeDay')}</button>
      </section>

      <section>
        <h2>Disconnect this phone</h2>
        {leaving ? (
          <>
            <p>You will need a code from another desk, or the recovery key, to come back.</p>
            <div className="pair">
              <button onClick={() => void attempt(async () => { await api('/sign-out', { method: 'POST' }); onForget(); })}>Yes, disconnect</button>
              <button onClick={() => setLeaving(false)}>Stay</button>
            </div>
          </>
        ) : <button onClick={() => setLeaving(true)}>Disconnect</button>}
      </section>
    </div>
  );
}

function DoctorFields({ queue }: { queue?: QueueInfo }) {
  return (
    <>
      <label>Doctor<input name="doctor" defaultValue={queue?.doctor} required maxLength={80} /></label>
      <label>Usual minutes per patient<input name="minutes" type="number" inputMode="numeric" min={1} max={120} defaultValue={queue?.averageMinutes ?? 6} required /></label>
    </>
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
  return <><p>Measured from the last {stats.days} {stats.days === 1 ? 'day' : 'days'}. The number in brackets is how many patients each result is based on.</p><dl>{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl></>;
}
const minutes = (n: number | null): string => (n === null ? 'No data' : `${n} min`);
const percent = (n: number | null): string => (n === null ? 'No data' : `${Math.round(n)}%`);
