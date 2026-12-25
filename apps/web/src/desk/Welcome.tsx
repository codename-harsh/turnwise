import { useState, type FormEvent } from 'react';
import { api, type DeskIdentity } from '../lib/api.ts';
import { Logo } from '../lib/ui.tsx';

const field = (form: FormData, name: string): string => String(form.get(name) ?? '').trim();

export function Welcome({ onReady }: { onReady: (identity: DeskIdentity) => void }) {
  const [mode, setMode] = useState<'new' | 'join'>('new');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<(DeskIdentity & { recoveryKey: string }) | null>(null);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      if (mode === 'new') {
        setCreated(await api('/clinics', { body: { name: field(form, 'name'), doctor: field(form, 'doctor'), averageMinutes: Number(form.get('minutes')), deviceName: 'First desk' } }));
      } else {
        onReady(await api<DeskIdentity>('/pair', { body: { code: field(form, 'code'), deviceName: field(form, 'device') } }));
      }
    } catch (e) {
      setError(navigator.onLine ? (e as Error).message : 'Setting up needs internet. After that, the desk works without it.');
    } finally {
      setBusy(false);
    }
  };

  if (created) {
    return (
      <main className="desk welcome">
        <Logo />
        <h1>Write this key on paper</h1>
        <p>If this phone is lost, this key is the only way back to {created.clinic.name}. It is shown once.</p>
        <p className="key">{created.recoveryKey}</p>
        <button className="primary wide" onClick={() => onReady({ clinic: created.clinic, device: created.device })}>I have written it down</button>
      </main>
    );
  }

  return (
    <main className="desk welcome">
      <Logo />
      <h1>{mode === 'new' ? 'Set up your clinic' : 'Join a clinic'}</h1>
      <div className="switch">
        <button aria-pressed={mode === 'new'} onClick={() => setMode('new')}>New clinic</button>
        <button aria-pressed={mode === 'join'} onClick={() => setMode('join')}>I have a code</button>
      </div>
      <form onSubmit={(e) => void submit(e)} key={mode}>
        {mode === 'new' ? (
          <>
            <label>Clinic name<input name="name" required maxLength={80} autoComplete="organization" /></label>
            <label>Doctor<input name="doctor" required maxLength={80} placeholder="Dr Sharma" /></label>
            <label>Usual minutes per patient<input name="minutes" type="number" inputMode="numeric" min={1} max={120} defaultValue={6} required /></label>
            <p className="muted">A rough guess is fine. Turnwise learns the real pace from your queue.</p>
          </>
        ) : (
          <>
            <label>Code or recovery key<input name="code" required maxLength={40} autoComplete="one-time-code" autoCapitalize="off" spellCheck={false} /></label>
            <label>Name for this desk<input name="device" required maxLength={40} placeholder="Doctor's phone" /></label>
          </>
        )}
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary wide" disabled={busy}>{mode === 'new' ? 'Open the desk' : 'Join'}</button>
      </form>
    </main>
  );
}
