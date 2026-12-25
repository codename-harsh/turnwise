import type { Db } from './db.ts';
import { hash } from './clinics.ts';

/** Counts requests in the database, so the limit holds across servers. Addresses are stored only as hashes. */
export class RateLimits {
  constructor(private readonly db: Db) {}

  async allow(name: string, who: string, max: number, seconds: number): Promise<boolean> {
    const [row] = await this.db.query<{ hits: number }>(
      `INSERT INTO rate_limits (key, hits, expires_at) VALUES ($1, 1, now() + make_interval(secs => $2))
       ON CONFLICT (key) DO UPDATE SET
         hits = CASE WHEN rate_limits.expires_at < now() THEN 1 ELSE rate_limits.hits + 1 END,
         expires_at = CASE WHEN rate_limits.expires_at < now() THEN EXCLUDED.expires_at ELSE rate_limits.expires_at END
       RETURNING hits`, [`${name}:${hash(who).slice(0, 32)}`, seconds]);
    return row!.hits <= max;
  }

  async clean(): Promise<void> {
    await this.db.query('DELETE FROM rate_limits WHERE expires_at < now()');
  }
}
