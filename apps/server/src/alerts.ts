import { generateRequestDetails, generateVAPIDKeys, type PushSubscription } from 'web-push';
import { leaveAt, statusLine, type Lang, type Prediction, type Token } from '@turnwise/core';
import type { Db } from './db.ts';
import type { Live, LiveSession } from './live.ts';
import { note, reason } from './logger.ts';

export type AlertKind = 'leave' | 'turn' | 'missed';
export interface PushMessage {
  title: string; body: string; url: string; tag: string;
  /** Rings and vibrates. The live line changes without a sound. */
  loud: boolean;
  /** Push services may deliver out of order. The phone keeps the newest. */
  at: number;
  /** Drawn into the small icon at the top of the phone. */
  number: string | null;
  /** Label of the button that stops the live line. */
  quiet: string;
}
/** Resolves to false when the phone has unsubscribed for good. */
export type PushSender = (subscription: PushSubscription, message: PushMessage) => Promise<boolean>;

interface AlertRow { link: string; token_id: string; session_id: string; subscription: PushSubscription; travel_minutes: number; lang: Lang; sent: AlertKind[]; live: boolean; shown: string | null }
export interface Subscriber { link: string; token: string; session: string; subscription: PushSubscription; travelMinutes: number; lang: Lang; live: boolean }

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

const QUIET: Record<Lang, string> = { en: 'Stop live updates', hi: 'लाइव अपडेट बंद करें' };

const LEASE_SECONDS = 30;

export class Alerts {
  private busy = false;
  private again = false;

  constructor(private readonly db: Db, private readonly live: Live, private readonly send: PushSender) {}

  async subscribe({ link, token, session, subscription, travelMinutes, lang, live }: Subscriber): Promise<void> {
    await this.db.query(
      `INSERT INTO alerts (link, token_id, session_id, subscription, travel_minutes, lang, live) VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (link) DO UPDATE SET subscription = EXCLUDED.subscription, travel_minutes = EXCLUDED.travel_minutes,
         lang = EXCLUDED.lang, live = EXCLUDED.live, shown = NULL`,
      [link, token, session, JSON.stringify(subscription), travelMinutes, lang, live]);
  }

  async unsubscribe(link: string): Promise<void> {
    await this.db.query('DELETE FROM alerts WHERE link = $1', [link]);
  }

  async quiet(link: string): Promise<void> {
    await this.db.query('UPDATE alerts SET live = false WHERE link = $1', [link]);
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
    const sessions = new Map((await this.live.getAll([...new Set(rows.map((r) => r.session_id))])).map((s) => [s.id, s]));
    await Promise.all(rows.map(async (row) => {
      const session = sessions.get(row.session_id);
      if (session) await this.check(row, session).catch((error) => note('error', 'alert_failed', { reason: reason(error) })); // the next run tries again
    }));
  }

  /**
   * An alert is marked as sent only after the push service takes it, so a crash in between
   * repeats it instead of losing it. The lease keeps two servers from sending it together.
   */
  private async check(row: AlertRow, session: LiveSession): Promise<void> {
    const token = session.state.tokens.get(row.token_id);
    if (!token) return;
    const prediction = session.predictions.get(token.id);
    const kind = dueAlert(token, prediction, row.travel_minutes, row.sent, Date.now());
    if (!kind) return this.updateLine(row, session);
    const leased = await this.db.query(
      `UPDATE alerts SET leased_until = now() + interval '${LEASE_SECONDS} seconds'
       WHERE link = $1 AND NOT ($2 = ANY(sent)) AND (leased_until IS NULL OR leased_until < now()) RETURNING 1`, [row.link, kind]);
    if (leased.length === 0) return;
    const [title, body] = TEXT[row.lang][kind](token.label, prediction?.ahead ?? 0);
    try {
      const alive = await this.send(row.subscription, message(row, session, title, body, true));
      if (alive) await this.db.query('UPDATE alerts SET sent = array_append(sent, $2), leased_until = NULL WHERE link = $1', [row.link, kind]);
      else await this.unsubscribe(row.link);
    } catch (error) {
      await this.db.query('UPDATE alerts SET leased_until = NULL WHERE link = $1', [row.link]);
      throw error;
    }
  }

  /** Keeps one notification current: the number with the doctor, the wait, and when to leave. */
  private async updateLine(row: AlertRow, session: LiveSession): Promise<void> {
    const view = row.live ? this.live.patient(session, row.token_id) : null;
    const line = view && statusLine(view, row.travel_minutes, row.lang, Date.now());
    if (!line) return;
    const text = `${line.title}\n${line.body}`;
    // Whoever changes the row sends the text. Everyone else finds it already changed.
    const mine = await this.db.query('UPDATE alerts SET shown = $2 WHERE link = $1 AND live AND shown IS DISTINCT FROM $2 RETURNING 1', [row.link, text]);
    if (mine.length === 0) return;
    try {
      if (!(await this.send(row.subscription, message(row, session, line.title, line.body, false)))) await this.unsubscribe(row.link);
    } catch (error) {
      await this.db.query('UPDATE alerts SET shown = NULL WHERE link = $1', [row.link]);
      throw error;
    }
  }
}

/** Every message about a token has the same tag, so the phone never shows more than one. */
function message(row: AlertRow, { state }: LiveSession, title: string, body: string, loud: boolean): PushMessage {
  const number = state.current ? state.tokens.get(state.current)!.label : null;
  return { title, body, loud, number, url: `/t/${row.link}`, tag: row.link, at: Date.now(), quiet: row.live ? QUIET[row.lang] : '' };
}

/** The key pair is created once and kept in the database, so there is nothing to configure. */
export async function webPushSender(db: Db, contact: string): Promise<{ publicKey: string; send: PushSender }> {
  await db.query(`INSERT INTO settings (key, value) VALUES ('vapid', $1) ON CONFLICT DO NOTHING`, [JSON.stringify(generateVAPIDKeys())]);
  const [{ value: keys }] = await db.query<{ value: { publicKey: string; privateKey: string } }>(`SELECT value FROM settings WHERE key = 'vapid'`) as [{ value: { publicKey: string; privateKey: string } }];
  return {
    publicKey: keys.publicKey,
    async send(subscription, message) {
      const { endpoint, method, headers, body } = generateRequestDetails(subscription, JSON.stringify(message), {
        vapidDetails: { subject: contact, publicKey: keys.publicKey, privateKey: keys.privateKey }, TTL: 20 * 60,
        // A phone that was off should get only the newest line, and a line is no reason to wake a sleeping phone.
        ...(message.loud ? { urgency: 'high' } : { urgency: 'normal', topic: message.tag }),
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
