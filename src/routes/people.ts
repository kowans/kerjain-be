import { Router } from 'express';
import { z } from 'zod';
import { ApiError } from '../lib/errors';
import { parseBody, SQL_TODAY_WIB, SQL_WEEK_START } from '../lib/http';
import { levelOf, xpTotals } from '../lib/xp';
import { Tenant, tenantRoute } from '../middleware/tenant';

// Leaderboard, profil anggota, dan pengelolaan anggota.
// INGAT: setiap query memberships di sini difilter m.org_id = org aktif (lihat README).
export const peopleRouter = Router();

export const BADGE_NAMES: Record<string, string> = {
  gercep: 'Gercep', penyelamat: 'Penyelamat', kalong: 'Kalong', anti_molor: 'Anti Molor', tukang_review: 'Tukang Review',
};
const brief = (r: any, withEmail = false) => ({
  id: r.user_id ?? r.id, displayName: r.display_name, avatarColor: r.avatar_color, ...(withEmail ? { email: r.email } : {}),
});

async function memberUsage(t: Tenant) {
  const r = await t.db.query(
    `SELECT (SELECT count(*)::int FROM memberships WHERE org_id = $1) AS used,
            (SELECT max_members FROM plan_limits WHERE plan = $2) AS lim`, [t.org.id, t.org.plan]);
  return { used: r.rows[0].used, limit: r.rows[0].lim };
}

async function loadMember(t: Tenant, userId: string) {
  const r = await t.db.query(
    `SELECT m.*, u.display_name, u.avatar_color, u.email FROM memberships m JOIN users u ON u.id = m.user_id
      WHERE m.org_id = $1 AND m.user_id = $2`, [t.org.id, userId]);
  if (r.rowCount === 0) throw new ApiError('NOT_FOUND');
  return r.rows[0];
}

async function ownerCount(t: Tenant) {
  return (await t.db.query(`SELECT count(*)::int n FROM memberships WHERE org_id = $1 AND role = 'owner'`, [t.org.id])).rows[0].n;
}

// GET /o/:slug/leaderboard?period=week|all
peopleRouter.get('/o/:slug/leaderboard', tenantRoute(async (req, res, t) => {
  const { period } = parseBody(z.object({ period: z.enum(['week', 'all']).default('week') }), req.query);
  const since = period === 'week' ? (await t.db.query(`SELECT ${SQL_WEEK_START} AS s`)).rows[0].s : null;
  const rows = (await t.db.query(
    `SELECT m.user_id, u.display_name, u.avatar_color,
            COALESCE((SELECT SUM(points) FROM xp_ledger x WHERE x.org_id = m.org_id AND x.user_id = m.user_id
                       AND ($2::timestamptz IS NULL OR x.created_at >= $2)), 0)::int AS xp,
            COALESCE((SELECT SUM(points) FROM xp_ledger x WHERE x.org_id = m.org_id AND x.user_id = m.user_id), 0)::int AS total,
            (SELECT count(*)::int FROM tasks tk WHERE tk.org_id = m.org_id AND tk.assignee_id = m.user_id
               AND tk.done_at IS NOT NULL AND ($2::timestamptz IS NULL OR tk.done_at >= $2)) AS done
       FROM memberships m JOIN users u ON u.id = m.user_id
      WHERE m.org_id = $1
      ORDER BY xp DESC, u.display_name`, [t.org.id, since])).rows;
  res.json({
    period, since,
    entries: rows.map((r, i) => ({ rank: i + 1, user: brief(r), xp: r.xp, level: levelOf(r.total).name, tasksDone: r.done })),
  });
}));

// GET /o/:slug/members
peopleRouter.get('/o/:slug/members', tenantRoute(async (_req, res, t) => {
  const withEmail = ['owner', 'admin'].includes(t.role);
  const rows = (await t.db.query(
    `SELECT m.user_id, m.role, m.division, m.joined_at, u.display_name, u.avatar_color, u.email,
            (SELECT count(*)::int FROM tasks tk WHERE tk.org_id = m.org_id AND tk.assignee_id = m.user_id AND tk.col <> 'beres') AS active
       FROM memberships m JOIN users u ON u.id = m.user_id
      WHERE m.org_id = $1
      ORDER BY array_position(ARRAY['owner','admin','member','viewer']::member_role[], m.role), u.display_name`,
    [t.org.id])).rows;
  res.json({
    items: rows.map((r) => ({ user: brief(r, withEmail), role: r.role, division: r.division, joinedAt: r.joined_at, activeTasks: r.active })),
    usage: await memberUsage(t),
  });
}));

// GET /o/:slug/members/:userId: profil di tenant ini
peopleRouter.get('/o/:slug/members/:userId', tenantRoute(async (req, res, t) => {
  const m = await loadMember(t, String(req.params.userId));
  const xp = await xpTotals(t.db, t.org.id, m.user_id);
  const features = (await t.db.query('SELECT features FROM plan_limits WHERE plan = $1', [t.org.plan])).rows[0].features;
  const badges = features.badges ? (await t.db.query(
    'SELECT badge, awarded_at FROM user_badges WHERE org_id = $1 AND user_id = $2 ORDER BY awarded_at', [t.org.id, m.user_id])).rows : [];
  // streak: hari berturut-turut dengan minimal 1 tugas beres, dihitung mundur dari hari ini (atau kemarin kalau hari ini belum ada)
  const days: string[] = (await t.db.query(
    `SELECT DISTINCT (done_at AT TIME ZONE 'Asia/Jakarta')::date::text AS d FROM tasks
      WHERE org_id = $1 AND assignee_id = $2 AND done_at IS NOT NULL ORDER BY d DESC LIMIT 60`, [t.org.id, m.user_id])).rows.map((r) => r.d);
  const today = (await t.db.query(`SELECT ${SQL_TODAY_WIB}::text AS d`)).rows[0].d;
  const set = new Set(days);
  const cursor = new Date(`${today}T00:00:00Z`);
  if (!set.has(today)) cursor.setUTCDate(cursor.getUTCDate() - 1);
  let streak = 0;
  while (set.has(cursor.toISOString().slice(0, 10))) { streak++; cursor.setUTCDate(cursor.getUTCDate() - 1); }
  const stats = (await t.db.query(
    `SELECT (SELECT count(*)::int FROM tasks WHERE org_id = $1 AND assignee_id = $2 AND done_at >= ${SQL_WEEK_START}) AS done_week,
            (SELECT count(*)::int FROM nudges WHERE org_id = $1 AND to_user = $2 AND created_at >= ${SQL_WEEK_START}) AS nudged_week,
            (SELECT count(*)::int FROM tasks WHERE org_id = $1 AND assignee_id = $2 AND col <> 'beres') AS active`,
    [t.org.id, m.user_id])).rows[0];
  res.json({
    user: brief(m), role: m.role, division: m.division, xp, level: levelOf(xp.total), streakDays: streak,
    badges: badges.map((b) => ({ code: b.badge, name: BADGE_NAMES[b.badge] ?? b.badge, awardedAt: b.awarded_at })),
    stats: { doneThisWeek: stats.done_week, nudgedThisWeek: stats.nudged_week, activeTasks: stats.active },
  });
}));

// PATCH /o/:slug/members/:userId: owner ubah role & divisi, admin hanya divisi
peopleRouter.patch('/o/:slug/members/:userId', tenantRoute(async (req, res, t) => {
  t.requireRole('owner', 'admin');
  const body = parseBody(z.object({
    role: z.enum(['owner', 'admin', 'member', 'viewer']).optional(),
    division: z.string().trim().max(40).nullish(),
  }), req.body);
  if (body.role && t.role !== 'owner') throw new ApiError('FORBIDDEN_ROLE', 'Hanya Ketua yang bisa mengubah role.');
  const m = await loadMember(t, String(req.params.userId));
  if (body.role && m.role === 'owner' && body.role !== 'owner' && (await ownerCount(t)) === 1) {
    throw new ApiError('LAST_OWNER', 'Organisasi harus punya minimal satu Ketua. Angkat Ketua lain dulu.');
  }
  await t.db.query(
    `UPDATE memberships SET role = COALESCE($3::member_role, role),
            division = CASE WHEN $4::boolean THEN $5 ELSE division END
      WHERE org_id = $1 AND user_id = $2`,
    [t.org.id, m.user_id, body.role ?? null, 'division' in body, body.division ?? null]);
  if (body.role && body.role !== m.role) {
    await t.log({ action: 'member.role_changed', targetType: 'user', targetId: m.user_id, meta: { from: m.role, to: body.role } });
  }
  const r = await loadMember(t, m.user_id);
  const active = (await t.db.query(
    `SELECT count(*)::int n FROM tasks WHERE org_id = $1 AND assignee_id = $2 AND col <> 'beres'`, [t.org.id, m.user_id])).rows[0].n;
  res.json({ user: brief(r, true), role: r.role, division: r.division, joinedAt: r.joined_at, activeTasks: active });
}));

// DELETE /o/:slug/members/:userId: owner mengeluarkan anggota, atau siapa pun keluar sendiri
peopleRouter.delete('/o/:slug/members/:userId', tenantRoute(async (req, res, t) => {
  const targetId = String(req.params.userId);
  if (targetId !== t.userId && t.role !== 'owner') throw new ApiError('FORBIDDEN_ROLE');
  const m = await loadMember(t, targetId);
  if (m.role === 'owner' && (await ownerCount(t)) === 1) {
    throw new ApiError('LAST_OWNER', 'Ketua terakhir tidak bisa keluar. Angkat Ketua lain dulu.');
  }
  // Kartu miliknya otomatis jadi tanpa pemilik (FK ON DELETE SET NULL); XP & badge di tenant ini ikut terhapus.
  await t.db.query('DELETE FROM memberships WHERE org_id = $1 AND user_id = $2', [t.org.id, targetId]);
  await t.log({ action: 'member.left', targetType: 'user', targetId, meta: { by: t.userId === targetId ? 'self' : 'owner' } });
  res.status(204).end();
}));

