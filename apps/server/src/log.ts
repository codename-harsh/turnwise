import { buildQueue, newId, type QueueEvent } from '@turnwise/core';
import type { Db } from './db.ts';

interface Row { id: string; device: string; hlc: string; at: number | string; body: QueueEvent['body']; seq: number }
const COLUMNS = 'seq, id, device, hlc, at, body';
const HISTORY_DAYS = 6;

/** The append-only event log of every session. A session id is "queue:day". */
export class EventLog {
  constructor(private readonly db: Db) {}

  /**
   * Adds events the log does not have yet, then returns everything after `cursor`.
   *
   * Locking the session row makes writers of one queue take turns. With a plain SERIAL a
   * slow transaction could commit number 41 after a reader has already moved past 42, and
   * that desk would never see event 41.
   */
  async sync(session: string, incoming: QueueEvent[], cursor: number, fromDesk: boolean) {
    const [queue, day] = session.split(':');
    return this.db.transaction(async (query) => {
      await query('INSERT INTO sessions (id, queue_id, day) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [session, queue, day]);
      const [row] = await query<{ last_seq: number }>('SELECT last_seq FROM sessions WHERE id = $1 FOR UPDATE', [session]);
      let seq = row!.last_seq;

      const known = new Set((incoming.length === 0 ? [] :
        await query<{ id: string }>('SELECT id FROM events WHERE session_id = $1 AND id = ANY($2::text[])', [session, incoming.map((e) => e.id)])).map((r) => r.id));
      const rows = incoming.filter((e) => !known.has(e.id) && known.add(e.id)).map((e) => ({ ...e, seq: ++seq }));
      if (rows.length > 0) {
        await query(
          `INSERT INTO events (session_id, seq, id, device, hlc, at, body)
           SELECT $1, r.seq, r.id, r.device, r.hlc, r.at, r.body
           FROM jsonb_to_recordset($2::jsonb) AS r(seq int, id text, device text, hlc text, at bigint, body jsonb)`, [session, JSON.stringify(rows)]);
        const tokens = rows.flatMap((e) => (e.body.type === 'issue' ? [e.body.token] : []));
        if (tokens.length > 0) await query('INSERT INTO tokens (id, session_id) SELECT unnest($1::text[]), $2 ON CONFLICT DO NOTHING', [tokens, session]);
      }
      await query('UPDATE sessions SET last_seq = $2, desk_seen_at = CASE WHEN $3 THEN now() ELSE desk_seen_at END WHERE id = $1', [session, seq, fromDesk]);
      const events = await query<Row>(`SELECT ${COLUMNS} FROM events WHERE session_id = $1 AND seq > $2 ORDER BY seq`, [session, cursor]);
      return { events: events.map(toEvent), added: rows.length, cursor: seq };
    });
  }

  async after(session: string, seq: number): Promise<{ events: QueueEvent[]; seq: number }> {
    const rows = await this.db.query<Row>(`SELECT ${COLUMNS} FROM events WHERE session_id = $1 AND seq > $2 ORDER BY seq`, [session, seq]);
    return { events: rows.map(toEvent), seq: rows.at(-1)?.seq ?? seq };
  }

  /** A link is either the patient's own token, or a follower who may only watch it. */
  async findLink(id: string): Promise<{ token: string; session: string; own: boolean } | undefined> {
    return (await this.db.query<{ token: string; session: string; own: boolean }>(
      `SELECT id AS token, session_id AS session, true AS own FROM tokens WHERE id = $1
       UNION ALL SELECT t.id, t.session_id, false FROM followers f JOIN tokens t ON t.id = f.token_id WHERE f.id = $1`, [id]))[0];
  }

  async follow(token: string): Promise<string> {
    const id = newId();
    await this.db.query('INSERT INTO followers (id, token_id) VALUES ($1, $2)', [id, token]);
    return id;
  }

  /** Consultation lengths from this doctor's last few days, oldest first. */
  async history(queue: string, beforeDay: string): Promise<number[]> {
    const rows = await this.db.query<Row & { session_id: string }>(
      `SELECT session_id, ${COLUMNS} FROM events WHERE session_id IN
         (SELECT id FROM sessions WHERE queue_id = $1 AND day < $2 AND last_seq > 0 ORDER BY day DESC LIMIT ${HISTORY_DAYS}) ORDER BY session_id, seq`, [queue, beforeDay]);
    const days = new Map<string, QueueEvent[]>();
    for (const row of rows) days.set(row.session_id, [...(days.get(row.session_id) ?? []), toEvent(row)]);
    return [...days.values()].flatMap((events) => buildQueue(events).consults);
  }
}

const toEvent = ({ id, device, hlc, at, body }: Row): QueueEvent => ({ id, device, hlc, at: Number(at), body });
