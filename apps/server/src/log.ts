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

  /** What is new in several sessions, each after its own position, with one query. */
  async after(positions: { id: string; seq: number }[]): Promise<Map<string, { events: QueueEvent[]; seq: number }>> {
    const result = new Map(positions.map((p) => [p.id, { events: [] as QueueEvent[], seq: p.seq }]));
    if (positions.length === 0) return result;
    const rows = await this.db.query<Row & { session_id: string }>(
      `SELECT e.session_id, e.seq, e.id, e.device, e.hlc, e.at, e.body
       FROM unnest($1::text[], $2::int[]) AS p(id, seq) JOIN events e ON e.session_id = p.id AND e.seq > p.seq ORDER BY e.session_id, e.seq`,
      [positions.map((p) => p.id), positions.map((p) => p.seq)]);
    for (const row of rows) {
      const entry = result.get(row.session_id)!;
      entry.events.push(toEvent(row));
      entry.seq = row.seq;
    }
    return result;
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

  /** Consultation lengths from the last few days before each session, oldest first, by session id. */
  async history(sessions: string[]): Promise<Map<string, number[]>> {
    const result = new Map(sessions.map((id) => [id, [] as number[]]));
    if (sessions.length === 0) return result;
    const parts = sessions.map((id) => id.split(':') as [string, string]);
    const earlier = await this.db.query<{ asked: string; id: string }>(
      `SELECT a.asked, s.id FROM unnest($1::text[], $2::text[], $3::date[]) AS a(asked, queue, day)
       CROSS JOIN LATERAL (SELECT id, day FROM sessions WHERE queue_id = a.queue AND day < a.day AND last_seq > 0 ORDER BY day DESC LIMIT ${HISTORY_DAYS}) s
       ORDER BY a.asked, s.day`, [sessions, parts.map((p) => p[0]), parts.map((p) => p[1])]);
    const days = await this.after([...new Set(earlier.map((e) => e.id))].map((id) => ({ id, seq: 0 })));
    for (const { asked, id } of earlier) result.get(asked)!.push(...buildQueue(days.get(id)!.events).consults);
    return result;
  }
}

const toEvent = ({ id, device, hlc, at, body }: Row): QueueEvent => ({ id, device, hlc, at: Number(at), body });
