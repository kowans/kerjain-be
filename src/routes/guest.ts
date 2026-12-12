import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import { withTx } from '../db';
import { ApiError } from '../lib/errors';
import { ah } from '../lib/http';
import { Tenant, tenantRoute } from '../middleware/tenant';
import { BOARD_SELECT, boardJson, buildColumns, recapOpen } from './boards';
import { BADGE_NAMES } from './people';
import { TASK_SELECT } from './tasks';

/** Link Tamu (papan baca-saja tanpa login) dan Rekap Acara per board. */
export const guestRouter = Router();      // butuh login
export const publicGuestRouter = Router(); // tanpa login

async function requireFeature(t: Tenant, feature: 'guest' | 'recap', label: string) {
  const f = (await t.db.query('SELECT features FROM plan_limits WHERE plan = $1', [t.org.plan])).rows[0].features;
  if (!f[feature]) throw new ApiError('FEATURE_NOT_IN_PLAN', `${label} ada di paket Kampus.`, { feature, plan: t.org.plan });
}

/** Board di tenant aktif (RLS). Tidak ketemu = 404 + audit access.denied, sama seperti detail board. */
async function loadBoard(t: Tenant, boardId: string) {
  const b = (await t.db.query(`${BOARD_SELECT} WHERE b.id = $1`, [boardId])).rows[0];
  if (!b) throw new ApiError('NOT_FOUND', undefined, undefined, { action: 'access.denied', targetType: 'board', targetId: boardId });
  return b;
}

const linkJson = (r: any) => r
  ? { enabled: true, token: r.token, createdAt: r.created_at }
  : { enabled: false, token: null, createdAt: null };

// ---------- Link Tamu (owner, admin; paket dengan fitur guest) ----------
guestRouter.get('/o/:slug/boards/:boardId/guest-link', tenantRoute(async (req, res, t) => {
  t.requireRole('owner', 'admin');
  await requireFeature(t, 'guest', 'Link Tamu');
  const b = await loadBoard(t, String(req.params.boardId));
  const r = (await t.db.query('SELECT token, created_at FROM guest_links WHERE board_id = $1', [b.id])).rows[0];
  res.json(linkJson(r));
}));

// POST = buat baru, atau ganti token (token lama langsung tidak berlaku)
guestRouter.post('/o/:slug/boards/:boardId/guest-link', tenantRoute(async (req, res, t) => {
  t.requireRole('owner', 'admin');
  await requireFeature(t, 'guest', 'Link Tamu');
  const b = await loadBoard(t, String(req.params.boardId));
  const token = randomBytes(32).toString('base64url'); // 43 karakter
  const r = (await t.db.query(
    `INSERT INTO guest_links (org_id, board_id, token, created_by) VALUES ($1, $2, $3, $4)
     ON CONFLICT (org_id, board_id) DO UPDATE SET token = EXCLUDED.token, created_by = EXCLUDED.created_by, created_at = now()
     RETURNING token, created_at, (xmax <> 0) AS rotated`,
    [t.org.id, b.id, token, t.userId])).rows[0];
  await t.log({ action: r.rotated ? 'guest_link.rotated' : 'guest_link.created', targetType: 'board', targetId: b.id });
  res.status(201).json(linkJson(r));
}));

guestRouter.delete('/o/:slug/boards/:boardId/guest-link', tenantRoute(async (req, res, t) => {
  t.requireRole('owner', 'admin');
  await requireFeature(t, 'guest', 'Link Tamu');
  const b = await loadBoard(t, String(req.params.boardId));
  const del = await t.db.query('DELETE FROM guest_links WHERE board_id = $1', [b.id]);
  if (del.rowCount) await t.log({ action: 'guest_link.revoked', targetType: 'board', targetId: b.id });
  res.status(204).end();
}));

// ---------- Halaman tamu: GET /guest/:token (tanpa Authorization) ----------
// Token salah, dicabut, atau paket sudah tidak punya guest: semuanya 404 yang sama.
publicGuestRouter.get('/guest/:token', ah(async (req, res) => {
  const token = String(req.params.token);
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new ApiError('NOT_FOUND');
  const body = await withTx({}, async (db) => {
    const g = (await db.query('SELECT * FROM guest_resolve($1)', [token])).rows[0];
    if (!g) return null;
    // Mulai dari sini koneksi terkunci ke tenant pemilik token; RLS menyaring seperti request biasa.
    await db.query("SELECT set_config('app.org_id', $1, true)", [g.org_id]);
    const b = (await db.query(`${BOARD_SELECT} WHERE b.id = $1`, [g.board_id])).rows[0];
    const tasks = (await db.query(`${TASK_SELECT} WHERE t.board_id = $1 ORDER BY t.position, t.created_at`, [b.id])).rows;
    const board: Record<string, unknown> = await boardJson(db, g.plan, b);
    delete board.taskCounts;
    delete board.recapAvailable;
    return { org: { name: g.org_name }, board, columns: buildColumns(tasks) };
  });
  if (!body) throw new ApiError('NOT_FOUND');
  res.json(body);
}));

// ---------- Rekap Acara (semua role; paket dengan fitur recap) ----------
guestRouter.get('/o/:slug/boards/:boardId/recap', tenantRoute(async (req, res, t) => {
  await requireFeature(t, 'recap', 'Rekap Acara');
  const b = await loadBoard(t, String(req.params.boardId));
  if (!recapOpen(b)) {
    throw new ApiError('RECAP_NOT_READY', undefined, { daysLeft: b.days_left, archived: b.archived_at !== null });
  }
  const totals = (await t.db.query(
    `SELECT count(*) FILTER (WHERE col = 'beres')::int AS done, count(*)::int AS total,
            (SELECT COALESCE(sum(x.points), 0)::int FROM xp_ledger x JOIN tasks tk ON tk.id = x.task_id WHERE tk.board_id = $1) AS xp
       FROM tasks WHERE board_id = $1`, [b.id])).rows[0];
  // per anggota: tugas beres di board ini + XP dari tugas board ini; topBadge = badge terakhir di tenant
  const members = (await t.db.query(
    `WITH done AS (SELECT assignee_id AS user_id, count(*)::int AS n FROM tasks
                    WHERE board_id = $1 AND col = 'beres' AND assignee_id IS NOT NULL GROUP BY 1),
          xp AS (SELECT x.user_id, sum(x.points)::int AS n FROM xp_ledger x JOIN tasks tk ON tk.id = x.task_id
                  WHERE tk.board_id = $1 GROUP BY 1)
     SELECT u.id, u.display_name, u.avatar_color, s.tasks_done, s.xp,
            (SELECT badge FROM user_badges ub WHERE ub.org_id = $2 AND ub.user_id = u.id
              ORDER BY awarded_at DESC, badge LIMIT 1) AS badge
       FROM (SELECT user_id, COALESCE(done.n, 0) AS tasks_done, COALESCE(xp.n, 0) AS xp
               FROM done FULL JOIN xp USING (user_id)) s
       JOIN memberships m ON m.org_id = $2 AND m.user_id = s.user_id
       JOIN users u ON u.id = m.user_id
      ORDER BY xp DESC, tasks_done DESC, u.display_name`, [b.id, t.org.id])).rows;
  res.json({
    board: { id: b.id, name: b.name, eventName: b.event_name, eventDate: b.event_date },
    totals: { tasksDone: totals.done, tasksTotal: totals.total, xp: totals.xp },
    members: members.map((m) => ({
      user: { id: m.id, displayName: m.display_name, avatarColor: m.avatar_color },
      tasksDone: m.tasks_done, xp: m.xp,
      topBadge: m.badge ? { code: m.badge, name: BADGE_NAMES[m.badge] ?? m.badge } : null,
    })),
  });
}));
