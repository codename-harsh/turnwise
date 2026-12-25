import type { Lang } from '@turnwise/core';
import { api } from '../lib/api.ts';
import type { AlertState } from './PatientScreen.tsx';

const APPLE = /iPhone|iPad/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
/** An iPhone rings for every message and cannot update one quietly, so there it gets only the important alerts. */
export const staysLive = !APPLE;

export function currentAlertState(turnedOn: boolean): AlertState {
  if (!('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window)) return APPLE ? 'install' : 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  return turnedOn && Notification.permission === 'granted' ? 'on' : 'off';
}

/** Alerts come from the server, because a phone stops this page soon after its screen turns off. */
export async function turnOnAlerts(link: string, travelMinutes: number, lang: Lang): Promise<AlertState> {
  const state = currentAlertState(false);
  if (state !== 'off') return state;
  if ((await Notification.requestPermission()) !== 'granted') return 'blocked';
  try {
    const registration = await navigator.serviceWorker.ready;
    const { key } = await api<{ key: string }>('/push-key');
    const subscription = await registration.pushManager.getSubscription()
      ?? await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    const { endpoint, keys } = subscription.toJSON();
    await api(`/t/${link}/alerts`, { body: { subscription: { endpoint, keys }, travelMinutes, lang, live: staysLive } });
    return 'on';
  } catch (error) {
    console.error('alerts could not be turned on', error);
    return 'failed';
  }
}

export async function turnOffAlerts(link: string): Promise<void> {
  await api(`/t/${link}/alerts`, { method: 'DELETE' });
  const registration = await navigator.serviceWorker.ready;
  for (const n of await registration.getNotifications({ tag: link })) n.close();
}
