import { buildQueue, type QueueEvent } from '@turnwise/core';
import type { Db } from './db.ts';

interface Row { id: string; device: string; hlc: string; at: number; body: QueueEvent['body'] }
const COLUMNS = 'id, device, hlc, at, body';
const HISTORY_DAYS = 6;

/** The append-only event log of every session. */
export class EventLog {
  constructor(private readonly db: Db) {}

  /**
   * Adds events the log does not have yet, then returns everything after `cursor`.
   *
   * Locking the session row makes writers of one queue take turns. With a plain SERIAL a
   * slow transaction could commit number 41 after a reader has already moved past 42, and
   * that desk would never see event 41.
   */
  async sync(session: string, clinicId: string, day: string, incoming: QueueEvent[], cursor: number) {
    return this.db.transaction(async (query) => {
      await query('INSERT INTO sessions (id, clinic_id, day) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [session, clinicId, day]);
      const [row] = await query<{ last_seq: number }>('SELECT last_seq FROM sessions WHERE id = $1 FOR UPDATE', [session]);
      let seq = row!.last_seq;

      const known = new Set((incoming.length === 0 ? [] :
        await query<{ id: string }>('SELECT id FROM events WHERE session_id = $1 AND id = ANY($2::text[])', [session, incoming.map((e) => e.id)])).map((r) => r.id));
      const added: QueueEvent[] = [];
      for (const event of incoming) {
        if (known.has(event.id)) continue;
        known.add(event.id);
        added.push(event);
        await query('INSERT INTO events (session_id, seq, id, device, hlc, at, body) VALUES ($1, $2, $3, $4, $5, $6, $7)',
          [session, ++seq, event.id, event.device, event.hlc, event.at, JSON.stringify(event.body)]);
        if (event.body.type === 'issue') {
          await query('INSERT INTO tokens (id, session_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [event.body.token, session]);
        }
      }
      if (added.length > 0) await query('UPDATE sessions SET last_seq = $2 WHERE id = $1', [session, seq]);
      const events = await query<Row>(`SELECT ${COLUMNS} FROM events WHERE session_id = $1 AND seq > $2 ORDER BY seq`, [session, cursor]);
      return { events: events.map(toEvent), added, cursor: seq };
    });
  }

  async read(session: string): Promise<QueueEvent[]> {
    return (await this.db.query<Row>(`SELECT ${COLUMNS} FROM events WHERE session_id = $1 ORDER BY seq`, [session])).map(toEvent);
  }

  async sessionOf(token: string): Promise<string | undefined> {
    return (await this.db.query<{ session_id: string }>('SELECT session_id FROM tokens WHERE id = $1', [token]))[0]?.session_id;
  }

  /** Consultation lengths from the clinic's last few days, oldest first. */
  async history(clinicId: string, beforeDay: string): Promise<number[]> {
    const rows = await this.db.query<Row & { session_id: string }>(
      `SELECT session_id, ${COLUMNS} FROM events WHERE session_id IN
         (SELECT id FROM sessions WHERE clinic_id = $1 AND day < $2 ORDER BY day DESC LIMIT ${HISTORY_DAYS}) ORDER BY session_id, seq`, [clinicId, beforeDay]);
    return [...Map.groupBy(rows, (r) => r.session_id).values()].flatMap((day) => buildQueue(day.map(toEvent)).consults);
  }
}

const toEvent = ({ id, device, hlc, at, body }: Row): QueueEvent => ({ id, device, hlc, at: Number(at), body });
