import { Request, Response } from 'express';
import { PoolClient } from 'pg';
import { withTx } from '../db';
import { ApiError, Audit, fromPg } from '../lib/errors';
import { ah } from '../lib/http';

export type Role = 'owner' | 'admin' | 'member' | 'viewer';

export interface Tenant {
  db: PoolClient;
  userId: string;
  org: { id: string; slug: string; name: string; plan: 'free' | 'pro' | 'kampus' };
  role: Role;
  /** Tulis activity log di tenant ini (ikut transaksi yang sedang berjalan). */
  log: (a: Audit) => Promise<void>;
  /** Lempar FORBIDDEN_ROLE kalau role saat ini tidak termasuk. */
  requireRole: (...roles: Role[]) => void;
}

async function insertLog(db: PoolClient, orgId: string, userId: string, path: string, a: Audit) {
  await db.query(
    `INSERT INTO activity_log (org_id, actor_id, action, target_type, target_id, meta)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [orgId, userId, a.action, a.targetType ?? null, a.targetId ?? null, { path, ...(a.meta ?? {}) }],
  );
}

/**
 * Inti multitenancy di sisi API. Untuk setiap request /o/:slug/...
 * 1. buka transaksi dengan app.user_id = user dari JWT
 * 2. cari organisasi dari slug + role user di memberships
 *    (RLS hanya mengizinkan organisasi tempat user jadi anggota, jadi slug tenant lain = 0 baris = 404)
 * 3. SET LOCAL app.org_id = org tersebut, sehingga semua query berikutnya tersaring RLS
 * 4. jalankan handler; kalau error membawa audit (access.denied, quota.blocked),
 *    catatan itu ditulis di transaksi baru karena transaksi utama di-rollback.
 */
export function tenantRoute(handler: (req: Request, res: Response, t: Tenant) => Promise<unknown>) {
  return ah(async (req, res) => {
    const userId = req.userId!;
    const slug = String(req.params.slug ?? '');
    let resolved: { orgId: string } | null = null;
    // Tahan respons sampai COMMIT selesai. Kalau dikirim dari dalam handler, klien bisa langsung
    // membaca ulang sebelum perubahan ter-commit (dan kalau COMMIT gagal, klien sudah terlanjur dapat 200).
    const realJson = res.json.bind(res);
    const realEnd = res.end.bind(res) as (...a: unknown[]) => Response;
    let send: (() => void) | null = null;
    res.json = ((body: unknown) => { send = () => realJson(body); return res; }) as typeof res.json;
    res.end = ((...a: unknown[]) => { send = () => realEnd(...a); return res; }) as typeof res.end;
    const restore = () => { res.json = realJson; res.end = realEnd as typeof res.end; };
    try {
      await withTx({ userId }, async (db) => {
        const r = await db.query(
          `SELECT o.id, o.slug, o.name, o.plan, m.role
             FROM organizations o
             JOIN memberships m ON m.org_id = o.id AND m.user_id = $2
            WHERE o.slug = $1`,
          [slug, userId],
        );
        if (r.rowCount === 0) throw new ApiError('NOT_FOUND');
        const row = r.rows[0];
        resolved = { orgId: row.id };
        await db.query("SELECT set_config('app.org_id', $1, true)", [row.id]);
        const t: Tenant = {
          db, userId,
          org: { id: row.id, slug: row.slug, name: row.name, plan: row.plan },
          role: row.role,
          log: (a) => insertLog(db, row.id, userId, req.originalUrl, a),
          requireRole: (...roles) => { if (!roles.includes(row.role)) throw new ApiError('FORBIDDEN_ROLE'); },
        };
        await handler(req, res, t);
      });
      restore();
      if (send) (send as () => void)();
    } catch (e) {
      restore();
      const err = e instanceof ApiError ? e : fromPg(e) ?? e;
      if (err instanceof ApiError && err.audit && resolved) {
        const orgId = (resolved as { orgId: string }).orgId;
        await withTx({ userId, orgId }, (db) => insertLog(db, orgId, userId, req.originalUrl, err.audit!))
          .catch((logErr) => console.error('gagal menulis audit', logErr));
      }
      throw err;
    }
  });
}
