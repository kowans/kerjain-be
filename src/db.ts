import { Pool, PoolClient } from 'pg';
import { config } from './config';

/** Pool aplikasi: role kerjain_app, selalu kena RLS. */
export const pool = new Pool({ connectionString: config.databaseUrl, max: 10 });

/** Pool admin: HANYA untuk Isolation Inspector (hitung total baris). Jangan dipakai di route biasa. */
export const adminPool = config.demoMode && config.adminDatabaseUrl
  ? new Pool({ connectionString: config.adminDatabaseUrl, max: 2 })
  : null;

export interface DbContext { userId?: string; orgId?: string; }

/**
 * Jalankan fn di dalam satu transaksi dengan konteks RLS.
 * set_config(..., true) = SET LOCAL: nilainya hilang saat transaksi selesai,
 * jadi koneksi yang kembali ke pool tidak membawa org tenant sebelumnya.
 */
export async function withTx<T>(ctx: DbContext, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      "SELECT set_config('app.user_id', $1, true), set_config('app.org_id', $2, true)",
      [ctx.userId ?? '', ctx.orgId ?? ''],
    );
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
