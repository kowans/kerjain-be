import { Router } from 'express';
import { z } from 'zod';
import { config } from '../config';
import { adminPool } from '../db';
import { ApiError } from '../lib/errors';
import { parseBody, SQL_TODAY_WIB } from '../lib/http';
import { tenantRoute } from '../middleware/tenant';

/** Workload Radar dan Isolation Inspector (mode demo). */
export const insightRouter = Router();

const OVERLOAD = 4;
const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Format YYYY-MM-DD');

// GET /o/:slug/radar?from=2026-12-14&days=7
insightRouter.get('/o/:slug/radar', tenantRoute(async (req, res, t) => {
  t.requireRole('owner', 'admin', 'viewer');
  const features = (await t.db.query('SELECT features FROM plan_limits WHERE plan = $1', [t.org.plan])).rows[0].features;
  if (!features.radar) {
    throw new ApiError('FEATURE_NOT_IN_PLAN', 'Workload Radar ada di paket Pro dan Kampus.', { feature: 'radar', plan: t.org.plan });
  }
  const q = parseBody(z.object({
    from: DATE.optional(),
    days: z.coerce.number().int().min(1).max(14).default(7),
  }), req.query);

  const days: string[] = (await t.db.query(
    `SELECT to_char(d, 'YYYY-MM-DD') AS d
       FROM generate_series(COALESCE($1::date, ${SQL_TODAY_WIB}), COALESCE($1::date, ${SQL_TODAY_WIB}) + ($2::int - 1), '1 day') d`,
    [q.from ?? null, q.days])).rows.map((r) => r.d);

  // per hari = tugas belum beres milik anggota dengan dueDate hari itu; activeTotal = semua tugas belum beres
  const rows = (await t.db.query(
    `SELECT u.id, u.display_name, u.avatar_color,
            count(tk.id)::int AS active_total,
            COALESCE(array_agg(to_char(tk.due_date, 'YYYY-MM-DD')) FILTER (WHERE tk.due_date IS NOT NULL), '{}') AS dues
       FROM memberships m
       JOIN users u ON u.id = m.user_id
       LEFT JOIN tasks tk ON tk.assignee_id = m.user_id AND tk.col <> 'beres'
      WHERE m.org_id = $1 AND m.role <> 'viewer'
      GROUP BY u.id, u.display_name, u.avatar_color
      ORDER BY active_total DESC, u.display_name`, [t.org.id])).rows;

  res.json({
    days,
    rows: rows.map((r) => ({
      user: { id: r.id, displayName: r.display_name, avatarColor: r.avatar_color },
      perDay: days.map((d) => (r.dues as string[]).filter((x) => x === d).length),
      activeTotal: r.active_total,
      overload: r.active_total > OVERLOAD,
    })),
    overloadThreshold: OVERLOAD,
  });
}));

const INSPECT_TABLES = ['tasks', 'boards', 'xp_ledger', 'user_badges', 'nudges', 'activity_log'] as const;

// GET /o/:slug/_demo/inspector: hanya saat DEMO_MODE=true
insightRouter.get('/o/:slug/_demo/inspector', tenantRoute(async (_req, res, t) => {
  if (!config.demoMode) throw new ApiError('NOT_FOUND');
  const session = (await t.db.query(
    `SELECT current_user AS db_role, current_setting('app.org_id', true) AS app_org,
            (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.tasks'::regclass) AS rls`)).rows[0];
  const me = (await t.db.query('SELECT display_name FROM users WHERE id = $1', [t.userId])).rows[0];

  const tables = [];
  for (const name of INSPECT_TABLES) {
    // visible: koneksi aplikasi (kerjain_app, kena RLS). totalInDb: koneksi admin, hanya count(*).
    const visible = (await t.db.query(`SELECT count(*)::int n FROM ${name}`)).rows[0].n;
    const totalInDb = adminPool ? (await adminPool.query(`SELECT count(*)::int n FROM ${name}`)).rows[0].n : null;
    tables.push({ name, visible, totalInDb });
  }
  const denied = (await t.db.query(
    `SELECT meta->>'path' AS path, created_at FROM activity_log
      WHERE action = 'access.denied' ORDER BY id DESC LIMIT 1`)).rows[0];

  res.json({
    org: { id: t.org.id, name: t.org.name },
    me: { displayName: me.display_name, role: t.role },
    session: { dbRole: session.db_role, appOrgId: session.app_org, rlsEnabled: session.rls },
    tables,
    lastDenied: denied ? { path: denied.path, status: 404, at: denied.created_at } : null,
  });
}));
