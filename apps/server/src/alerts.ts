import { generateRequestDetails, generateVAPIDKeys, type PushSubscription } from 'web-push';
import { leaveAt, type Prediction, type Token } from '@turnwise/core';
import type { Db } from './db.ts';
import type { Live, LiveSession } from './live.ts';

export type AlertKind = 'leave' | 'turn' | 'missed';
export type Lang = 'hi' | 'en';
export interface PushMessage { title: string; body: string; url: string; tag: string }
/** Resolves to false when the phone has unsubscribed for good. */
export type PushSender = (subscription: PushSubscription, message: PushMessage) => Promise<boolean>;

interface AlertRow { token_id: string; session_id: string; subscription: PushSubscription; travel_minutes: number; lang: Lang; sent: AlertKind[] }

export function dueAlert(token: Token, prediction: Prediction | undefined, travelMinutes: number, sent: readonly AlertKind[], now: number): AlertKind | null {
  const once = (kind: AlertKind): AlertKind | null => (sent.includes(kind) ? null : kind);
  if (token.status === 'serving') return once('turn');
  if (token.status === 'skipped') return once('missed');
  if (token.status === 'waiting' && token.arrivedAt === undefined && prediction && now >= leaveAt(prediction, travelMinutes)) return once('leave');
  return null;
}

const TEXT: Record<Lang, Record<AlertKind, (label: string, ahead: number) => [string, string]>> = {
  en: {
    leave: (l, n) => ['Time to leave', `Token ${l}: ${n === 0 ? 'you are next' : `${n} ahead of you`}. Start for the clinic now.`],
    turn: (l) => ['It is your turn', `Token ${l}: please go in to the doctor.`],
    missed: (l) => ['You missed your turn', `Token ${l}: tell the reception desk and they will add you back.`],
  },
  hi: {
    leave: (l, n) => ['अब निकलिए', `टोकन ${l}: ${n === 0 ? 'अगला नंबर आपका है' : `आपसे आगे ${n} मरीज़ हैं`}। अभी क्लिनिक के लिए निकलिए।`],
    turn: (l) => ['आपकी बारी आ गई', `टोकन ${l}: कृपया डॉक्टर के पास जाइए।`],
    missed: (l) => ['आपकी बारी निकल गई', `टोकन ${l}: रिसेप्शन पर बताइए, आपको फिर से जोड़ दिया जाएगा।`],
  },
};

const LEASE_SECONDS = 30;

export class Alerts {
  private busy = false;
  private again = false;

  constructor(private readonly db: Db, private readonly live: Live, private readonly send: PushSender) {}

  async subscribe(token: string, session: string, subscription: PushSubscription, travelMinutes: number, lang: Lang): Promise<void> {
    await this.db.query(
      `INSERT INTO alerts (token_id, session_id, subscription, travel_minutes, lang) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (token_id) DO UPDATE SET subscription = EXCLUDED.subscription, travel_minutes = EXCLUDED.travel_minutes, lang = EXCLUDED.lang`,
      [token, session, JSON.stringify(subscription), travelMinutes, lang]);
  }

  /** Sends every alert that is due. */
  async run(): Promise<void> {
    if (this.busy) {
      this.again = true;
      return;
    }
    this.busy = true;
    try {
      do {
        this.again = false;
        await this.checkAll();
      } while (this.again);
    } finally {
      this.busy = false;
    }
  }

  private async checkAll(): Promise<void> {
    const rows = await this.db.query<AlertRow>(
      `SELECT a.* FROM alerts a JOIN sessions s ON s.id = a.session_id WHERE s.day >= current_date - 1 AND NOT ('turn' = ANY(a.sent))`);
    for (const id of new Set(rows.map((r) => r.session_id))) {
      const session = await this.live.get(id);
      if (!session) continue;
      await Promise.all(rows.filter((r) => r.session_id === id).map((row) =>
        this.check(row, session).catch((error) => console.error('alert failed, will retry', (error as Error).message))));
    }
  }

  /**
   * An alert is marked as sent only after the push service takes it, so a crash in between
   * repeats it instead of losing it. The lease keeps two servers from sending it together.
   * A repeat carries the same tag, so the phone replaces the first notification.
   */
  private async check(row: AlertRow, session: LiveSession): Promise<void> {
    const token = session.state.tokens.get(row.token_id);
    if (!token) return;
    const prediction = session.predictions.get(token.id);
    const kind = dueAlert(token, prediction, row.travel_minutes, row.sent, Date.now());
    if (!kind) return;
    const leased = await this.db.query(
      `UPDATE alerts SET leased_until = now() + interval '${LEASE_SECONDS} seconds'
       WHERE token_id = $1 AND NOT ($2 = ANY(sent)) AND (leased_until IS NULL OR leased_until < now()) RETURNING 1`, [token.id, kind]);
    if (leased.length === 0) return;
    const [title, body] = TEXT[row.lang][kind](token.label, prediction?.ahead ?? 0);
    try {
      const alive = await this.send(row.subscription, { title, body, url: `/t/${token.id}`, tag: `${token.id}-${kind}` });
      if (alive) await this.db.query('UPDATE alerts SET sent = array_append(sent, $2), leased_until = NULL WHERE token_id = $1', [token.id, kind]);
      else await this.db.query('DELETE FROM alerts WHERE token_id = $1', [token.id]);
    } catch (error) {
      await this.db.query('UPDATE alerts SET leased_until = NULL WHERE token_id = $1', [token.id]);
      throw error;
    }
  }
}

/** The key pair is created once and kept in the database, so there is nothing to configure. */
export async function webPushSender(db: Db, contact: string): Promise<{ publicKey: string; send: PushSender }> {
  await db.query(`INSERT INTO settings (key, value) VALUES ('vapid', $1) ON CONFLICT DO NOTHING`, [JSON.stringify(generateVAPIDKeys())]);
  const [{ value: keys }] = await db.query<{ value: { publicKey: string; privateKey: string } }>(`SELECT value FROM settings WHERE key = 'vapid'`) as [{ value: { publicKey: string; privateKey: string } }];
  return {
    publicKey: keys.publicKey,
    async send(subscription, message) {
      const { endpoint, method, headers, body } = generateRequestDetails(subscription, JSON.stringify(message), {
        vapidDetails: { subject: contact, publicKey: keys.publicKey, privateKey: keys.privateKey }, TTL: 20 * 60, urgency: 'high',
      });
      const { 'Content-Length': _length, ...rest } = headers as Record<string, string>;
      const response = await fetch(endpoint, { method, headers: rest, body: body as Uint8Array<ArrayBuffer>, signal: AbortSignal.timeout(10_000) });
      await response.body?.cancel();
      if (response.status === 404 || response.status === 410) return false;
      if (!response.ok) throw new Error(`push service answered ${response.status}`);
      return true;
    },
  };
}
