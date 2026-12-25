import { readdir, readFile, mkdir } from 'node:fs/promises';
import pg from 'pg';

export type Query = <T = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<T[]>;

export interface Db {
  query: Query;
  transaction<T>(work: (query: Query) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/**
 * PostgreSQL when DATABASE_URL is set. Otherwise PGlite, which is PostgreSQL compiled to
 * WebAssembly and stored in a folder, so the project runs on a laptop with nothing installed.
 */
export async function openDb(url: string | undefined, folder = 'data/pglite'): Promise<Db> {
  const db = url ? postgres(url) : await pglite(folder);
  await migrate(db);
  return db;
}

function postgres(url: string): Db {
  pg.types.setTypeParser(pg.types.builtins.INT8, Number);
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  pool.on('error', (error) => console.error('idle database connection failed', error.message));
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

async function pglite(folder: string): Promise<Db> {
  const { PGlite } = await import('@electric-sql/pglite');
  if (!folder.startsWith('memory://')) await mkdir(folder, { recursive: true });
  const lite = await PGlite.create(folder);
  return {
    query: async (sql, params) => (await lite.query(sql, params)).rows as never,
    transaction: (work) => lite.transaction((tx) => work(async (sql, params) => (await tx.query(sql, params)).rows as never)),
    close: () => lite.close(),
  };
}

async function migrate(db: Db): Promise<void> {
  const folder = new URL('../migrations/', import.meta.url);
  await db.query('CREATE TABLE IF NOT EXISTS migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
  for (const name of (await readdir(folder)).filter((f) => f.endsWith('.sql')).sort()) {
    const sql = await readFile(new URL(name, folder), 'utf8');
    await db.transaction(async (query) => {
      await query('LOCK TABLE migrations IN EXCLUSIVE MODE');
      if ((await query('SELECT 1 FROM migrations WHERE name = $1', [name])).length > 0) return;
      for (const statement of sql.replace(/--.*$/gm, '').split(';')) if (statement.trim()) await query(statement);
      await query('INSERT INTO migrations (name) VALUES ($1)', [name]);
    });
  }
}
