import { useEffect, useState } from 'react';
import { RejectedError, type ClinicInfo, type SyncResponse, type Transport } from '@turnwise/core';

export class ApiError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export async function api<T>(path: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method: options.method ?? (options.body === undefined ? 'GET' : 'POST'),
    signal: AbortSignal.timeout(12_000),
    ...(options.body !== undefined && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(options.body) }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new ApiError(response.status, data.message ?? 'The server did not answer.');
  return data as T;
}

/** Every sync also brings the clinic's current doctors, in case another desk changed them. */
export const syncTransport = (onClinic: (clinic: ClinicInfo) => void): Transport => async (request) => {
  try {
    const reply = await api<SyncResponse & { clinic: ClinicInfo }>('/sync', { body: request });
    onClinic(reply.clinic);
    return reply;
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) throw new RejectedError();
    throw error;
  }
};

export interface DeskIdentity {
  clinic: ClinicInfo;
  /** `role` is missing on a phone that was set up before roles existed. Those are owners. */
  device: { id: string; clinicId: string; lane: string; name: string; role?: 'owner' | 'desk' };
}

const SILENT_MS = 40_000;
const RECHECK_MS = 10_000;
/** Streams are restarted now and then by design. Only a longer gap is worth telling the reader about. */
const LOST_AFTER_MS = 6_000;

/**
 * Follows a live stream and asks again by itself when the stream goes quiet, for example
 * behind a proxy that does not pass streams through.
 */
export function useLive<T>(path: string): { data: T | null; connected: boolean; missing: boolean } {
  const [value, set] = useState<{ data: T | null; connected: boolean; missing: boolean }>({ data: null, connected: true, missing: false });
  useEffect(() => {
    let source: EventSource | undefined;
    let lost: ReturnType<typeof setTimeout> | undefined;
    let heard = Date.now();
    let closed = false;

    const show = (data: T) => {
      if (closed) return;
      heard = Date.now();
      clearTimeout(lost);
      lost = undefined;
      set({ data, connected: true, missing: false });
    };
    const trouble = () => { lost ??= setTimeout(() => set((v) => ({ ...v, connected: false })), LOST_AFTER_MS); };
    const ask = () => fetch(`/api${path}`, { signal: AbortSignal.timeout(8_000) }).then(async (r) => {
      if (r.ok) show(await r.json() as T);
      else if (r.status === 404 && !closed) set((v) => ({ ...v, missing: true }));
      else trouble();
    }).catch(trouble);
    const open = () => {
      source?.close();
      source = new EventSource(`/api${path}/live`);
      source.onmessage = (e) => show(JSON.parse(e.data) as T);
      source.onerror = trouble;
    };
    const check = setInterval(() => {
      if (document.hidden) return;
      if (source?.readyState === EventSource.CLOSED) { void ask(); open(); } else if (Date.now() - heard > SILENT_MS) void ask();
    }, RECHECK_MS);
    // A phone freezes background pages, so start again as soon as it is looked at.
    const wake = () => { if (!document.hidden) { void ask(); open(); } };

    void ask();
    open();
    document.addEventListener('visibilitychange', wake);
    addEventListener('online', wake);
    return () => {
      closed = true;
      source?.close();
      clearInterval(check);
      clearTimeout(lost);
      document.removeEventListener('visibilitychange', wake);
      removeEventListener('online', wake);
    };
  }, [path]);
  return value;
}
