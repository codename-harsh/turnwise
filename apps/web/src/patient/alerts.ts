import { api } from '../lib/api.ts';
import type { Lang } from '../lib/i18n.ts';
import type { AlertState } from './PatientScreen.tsx';

export function currentAlertState(turnedOn: boolean): AlertState {
  if (!('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window)) {
    return /iPhone|iPad/.test(navigator.userAgent) ? 'install' : 'unsupported';
  }
  if (Notification.permission === 'denied') return 'blocked';
  return turnedOn && Notification.permission === 'granted' ? 'on' : 'off';
}

/** Alerts come from the server, because a phone stops this page soon after its screen turns off. */
export async function turnOnAlerts(token: string, travelMinutes: number, lang: Lang): Promise<AlertState> {
  const state = currentAlertState(false);
  if (state !== 'off') return state;
  if ((await Notification.requestPermission()) !== 'granted') return 'blocked';
  try {
    const registration = await navigator.serviceWorker.ready;
    const { key } = await api<{ key: string }>('/push-key');
    const subscription = await registration.pushManager.getSubscription()
      ?? await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    const { endpoint, keys } = subscription.toJSON();
    await api(`/t/${token}/alerts`, { body: { subscription: { endpoint, keys }, travelMinutes, lang } });
    return 'on';
  } catch (error) {
    console.error('alerts could not be turned on', error);
    return 'failed';
  }
}
