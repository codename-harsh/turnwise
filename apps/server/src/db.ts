import pg from 'pg';
import { note } from './logger.ts';

export type Query = <T = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<T[]>;

export interface Db {
  query: Query;
  transaction<T>(work: (query: Query) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export function postgres(url: string, connections = 10): Db {
  const pool = new pg.Pool({ connectionString: url, max: connections, idleTimeoutMillis: 10_000, connectionTimeoutMillis: 8_000, statement_timeout: 8_000 });
  pool.on('error', (error: Error) => note('error', 'database_connection_lost', { reason: error.message }));
  const using = (client: pg.Pool | pg.PoolClient): Query => async (sql, params) => (await client.query(sql, params)).rows as never;
  return {
    query: using(pool),
    async transaction(work) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await work(using(client));
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}
