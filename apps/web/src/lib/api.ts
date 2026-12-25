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

export const syncTransport: Transport = async (request) => {
  try {
    return await api<SyncResponse>('/sync', { body: request });
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) throw new RejectedError();
    throw error;
  }
};

export interface DeskIdentity {
  clinic: ClinicInfo;
  device: { id: string; clinicId: string; lane: string; name: string };
}

/** Follows a live stream. The browser retries by itself, except after an HTTP error, which is retried here. */
export function useLive<T>(path: string): { data: T | null; connected: boolean; missing: boolean } {
  const [value, set] = useState<{ data: T | null; connected: boolean; missing: boolean }>({ data: null, connected: false, missing: false });
  useEffect(() => {
    let source: EventSource;
    let retry: ReturnType<typeof setTimeout>;
    const open = () => {
      source = new EventSource(`/api${path}`);
      source.onmessage = (e) => {
        const data = JSON.parse(e.data) as T | null;
        set({ data, connected: true, missing: data === null });
      };
      source.onerror = () => {
        set((v) => ({ ...v, connected: false }));
        if (source.readyState !== EventSource.CLOSED) return;
        clearTimeout(retry);
        retry = setTimeout(open, 5_000);
        fetch(`/api${path.replace(/\/live$/, '')}`).then((r) => set((v) => ({ ...v, missing: r.status === 404 })), () => {});
      };
    };
    // A phone freezes background pages, so start again as soon as it is looked at.
    const wake = () => { if (!document.hidden) { source.close(); clearTimeout(retry); open(); } };
    open();
    document.addEventListener('visibilitychange', wake);
    return () => { source.close(); clearTimeout(retry); document.removeEventListener('visibilitychange', wake); };
  }, [path]);
  return value;
}
