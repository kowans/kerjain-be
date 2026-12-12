import { Router } from 'express';
import { PoolClient } from 'pg';
import { z } from 'zod';
import { ApiError } from '../lib/errors';
import { parseBody, SQL_TODAY_WIB } from '../lib/http';
import { Tenant, tenantRoute } from '../middleware/tenant';
import { TASK_SELECT, taskJson } from './tasks';

export const boardsRouter = Router();

export const BOARD_SELECT = `
  SELECT b.id, b.name, b.event_name, b.event_date::text, b.archived_at,
         (b.event_date - ${SQL_TODAY_WIB}) AS days_left,
         (SELECT jsonb_object_agg(c, n) FROM (SELECT col::text AS c, count(*) AS n FROM tasks WHERE board_id = b.id GROUP BY col) s) AS counts
    FROM boards b`;

/** Board -> JSON. Dipakai juga oleh halaman tamu (guest.ts), jadi cukup butuh koneksi + paket. */
export async function boardJson(db: PoolClient, plan: string, r: any) {
  const f = (await db.query('SELECT features FROM plan_limits WHERE plan = $1', [plan])).rows[0].features;
  const counts = { ide: 0, dikerjain: 0, review: 0, beres: 0, butuh_bantuan: 0, ...(r.counts ?? {}) };
  return {
    id: r.id, name: r.name, eventName: r.event_name, eventDate: r.event_date,
    daysLeft: r.days_left, panicMode: Boolean(f.panic && r.days_left !== null && r.days_left >= 0 && r.days_left <= 3),
    archivedAt: r.archived_at, taskCounts: Object.fromEntries(Object.entries(counts).map(([k, v]) => [k, Number(v)])),
    recapAvailable: Boolean(f.recap) && recapOpen(r),
  };
}

/** Rekap terbuka setelah hari H (daysLeft < 0) atau setelah board diarsipkan. */
export const recapOpen = (r: { days_left: number | null; archived_at: unknown }) =>
  r.archived_at !== null || (r.days_left !== null && r.days_left < 0);

/** Hitung pemakaian board. lock=true mengunci baris organisasi agar cek kuota tidak balapan. */
async function boardUsage(t: Tenant, lock = false) {
  if (lock) await t.db.query('SELECT 1 FROM organizations WHERE id = $1 FOR UPDATE', [t.org.id]);
  const r = await t.db.query(
    `SELECT (SELECT count(*)::int FROM boards WHERE archived_at IS NULL) AS used,
            (SELECT max_boards FROM plan_limits WHERE plan = $1) AS lim`, [t.org.plan]);
  return { used: r.rows[0].used, limit: r.rows[0].lim };
}

boardsRouter.get('/o/:slug/boards', tenantRoute(async (req, res, t) => {
  const archived = req.query.archived === 'true';
  const rows = (await t.db.query(
    `${BOARD_SELECT} WHERE (b.archived_at IS NOT NULL) = $1 ORDER BY b.event_date NULLS LAST, b.created_at`, [archived])).rows;
  res.json({ items: await Promise.all(rows.map((r) => boardJson(t.db, t.org.plan, r))), usage: await boardUsage(t) });
}));

boardsRouter.post('/o/:slug/boards', tenantRoute(async (req, res, t) => {
  t.requireRole('owner', 'admin');
  const body = parseBody(z.object({
    name: z.string().trim().min(1, 'Wajib diisi').max(80),
    eventName: z.string().trim().max(80).nullish(),
    eventDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Format YYYY-MM-DD').nullish(),
  }), req.body);

  // Cek kuota di API dulu supaya pesannya ramah; trigger enforce_quota di DB tetap jadi lapisan kedua.
  const usage = await boardUsage(t, true);
  if (usage.limit !== null && usage.used >= usage.limit) {
    throw new ApiError('QUOTA_BOARDS',
      `Kuota board paket ${t.org.plan === 'free' ? 'Free' : 'Pro'} sudah penuh (${usage.used} dari ${usage.limit}). Arsipkan board lama atau upgrade paket.`,
      { ...usage, plan: t.org.plan }, { action: 'quota.blocked', meta: { code: 'QUOTA_BOARDS', ...usage } });
  }
  const id = (await t.db.query(
    `INSERT INTO boards (org_id, name, event_name, event_date, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [t.org.id, body.name, body.eventName ?? null, body.eventDate ?? null, t.userId])).rows[0].id;
  await t.log({ action: 'board.created', targetType: 'board', targetId: id, meta: { name: body.name } });
  const row = (await t.db.query(`${BOARD_SELECT} WHERE b.id = $1`, [id])).rows[0];
  res.status(201).json(await boardJson(t.db, t.org.plan, row));
}));

export const COLUMN_LABELS: Record<string, string> = {
  ide: 'Ide', dikerjain: 'Dikerjain', review: 'Review', beres: 'Beres', butuh_bantuan: 'Butuh Bantuan',
};

/** Kelompokkan baris TASK_SELECT per kolom; kolom Butuh Bantuan hanya muncul kalau ada isinya. */
export const buildColumns = (tasks: any[]) => Object.keys(COLUMN_LABELS)
  .map((key) => ({ key, label: COLUMN_LABELS[key], tasks: tasks.filter((x) => x.col === key).map(taskJson) }))
  .filter((c) => c.key !== 'butuh_bantuan' || c.tasks.length > 0);

// GET /o/:slug/boards/:boardId: papan kanban lengkap dalam satu panggilan
boardsRouter.get('/o/:slug/boards/:boardId', tenantRoute(async (req, res, t) => {
  const b = (await t.db.query(`${BOARD_SELECT} WHERE b.id = $1`, [req.params.boardId])).rows[0];
  if (!b) {
    throw new ApiError('NOT_FOUND', undefined, undefined,
      { action: 'access.denied', targetType: 'board', targetId: String(req.params.boardId) });
  }
  const tasks = (await t.db.query(`${TASK_SELECT} WHERE t.board_id = $1 ORDER BY t.position, t.created_at`, [b.id])).rows;
  const members = (await t.db.query(
    `SELECT u.id, u.display_name, u.avatar_color, m.role
       FROM memberships m JOIN users u ON u.id = m.user_id
      WHERE m.org_id = $1 ORDER BY u.display_name`, [t.org.id])).rows;
  const board = await boardJson(t.db, t.org.plan, b);
  delete (board as Partial<typeof board>).taskCounts;
  const columns = buildColumns(tasks);
  res.json({
    board, columns,
    members: members.map((m) => ({ id: m.id, displayName: m.display_name, avatarColor: m.avatar_color, role: m.role })),
  });
}));

// PATCH /o/:slug/boards/:boardId: ubah atau arsipkan board (owner, admin)
boardsRouter.patch('/o/:slug/boards/:boardId', tenantRoute(async (req, res, t) => {
  t.requireRole('owner', 'admin');
  const body = parseBody(z.object({
    name: z.string().trim().min(1).max(80).optional(),
    eventName: z.string().trim().max(80).nullish(),
    eventDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Format YYYY-MM-DD').nullish(),
    archived: z.boolean().optional(),
  }), req.body);
  const cur = (await t.db.query('SELECT * FROM boards WHERE id = $1', [req.params.boardId])).rows[0];
  if (!cur) throw new ApiError('NOT_FOUND');

  // Membuka arsip = board aktif bertambah, jadi kuota dicek lagi (trigger hanya menjaga INSERT)
  if (body.archived === false && cur.archived_at) {
    const usage = await boardUsage(t, true);
    if (usage.limit !== null && usage.used >= usage.limit) {
      throw new ApiError('QUOTA_BOARDS', `Kuota board sudah penuh (${usage.used} dari ${usage.limit}).`,
        { ...usage, plan: t.org.plan }, { action: 'quota.blocked', meta: { code: 'QUOTA_BOARDS', ...usage } });
    }
  }
  await t.db.query(
    `UPDATE boards SET
       name = COALESCE($2, name),
       event_name = CASE WHEN $3::boolean THEN $4 ELSE event_name END,
       event_date = CASE WHEN $5::boolean THEN $6::date ELSE event_date END,
       archived_at = CASE WHEN $7::boolean IS NULL THEN archived_at WHEN $7 THEN COALESCE(archived_at, now()) ELSE NULL END
     WHERE id = $1`,
    [cur.id, body.name ?? null, 'eventName' in body, body.eventName ?? null, 'eventDate' in body, body.eventDate ?? null,
      body.archived ?? null]);
  if (body.archived === true && !cur.archived_at) await t.log({ action: 'board.archived', targetType: 'board', targetId: cur.id });
  const row = (await t.db.query(`${BOARD_SELECT} WHERE b.id = $1`, [cur.id])).rows[0];
  res.json(await boardJson(t.db, t.org.plan, row));
}));
