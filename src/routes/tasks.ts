import { Router } from 'express';
import { PoolClient } from 'pg';
import { z } from 'zod';
import { ApiError } from '../lib/errors';
import { parseBody, SQL_TODAY_WIB } from '../lib/http';
import { addAwards, Award, checkBadges, isOnTime, levelOf, SIZE_XP, xpTotals } from '../lib/xp';
import { Tenant, tenantRoute } from '../middleware/tenant';

export const tasksRouter = Router();

export const TASK_SELECT = `
  SELECT t.*, t.due_date::text AS due, u.display_name, u.avatar_color,
         (t.col <> 'beres' AND t.due_date IS NOT NULL AND t.due_date <= ${SQL_TODAY_WIB} + 1) AS hot,
         (t.col <> 'beres' AND t.due_date IS NOT NULL AND t.due_date < ${SQL_TODAY_WIB}) AS late
    FROM tasks t LEFT JOIN users u ON u.id = t.assignee_id`;

export const taskJson = (r: any) => ({
  id: r.id, boardId: r.board_id, title: r.title, description: r.description, col: r.col, size: r.size,
  position: r.position,
  assignee: r.assignee_id ? { id: r.assignee_id, displayName: r.display_name, avatarColor: r.avatar_color } : null,
  dueDate: r.due, doneAt: r.col === 'beres' ? r.done_at : null, hot: r.hot, late: r.late,
  createdAt: r.created_at, updatedAt: r.updated_at,
});

const COLS = ['ide', 'dikerjain', 'review', 'beres', 'butuh_bantuan'] as const;
const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Format YYYY-MM-DD');

export async function loadTask(t: Tenant, id: string) {
  const r = await t.db.query(`${TASK_SELECT} WHERE t.id = $1`, [id]);
  if (r.rowCount === 0) {
    // Task tenant lain tidak terlihat karena RLS -> 404 + dicatat (adegan "uji serangan")
    throw new ApiError('NOT_FOUND', undefined, undefined, { action: 'access.denied', targetType: 'task', targetId: id });
  }
  return r.rows[0];
}

/** Tutup celah urutan di kolom lama lalu sisipkan di posisi baru. */
/** Hasil XP untuk balasan /move dan /catch: daftar award + ringkasan XP saya (level naik, badge baru). */
export async function xpResult(t: Tenant, awards: Award[], before: { total: number; week: number }) {
  if (!awards.length) return null;
  const features = (await t.db.query('SELECT features FROM plan_limits WHERE plan = $1', [t.org.plan])).rows[0].features;
  let myBadges: string[] = [];
  if (features.badges) {
    for (const u of [...new Set(awards.map((a) => a.userId))]) {
      const b = await checkBadges(t.db, t.org.id, u);
      if (u === t.userId) myBadges = b;
    }
  }
  const after = await xpTotals(t.db, t.org.id, t.userId);
  return {
    awards,
    me: { ...after, level: levelOf(after.total).name,
      leveledUp: levelOf(after.total).name !== levelOf(before.total).name, newBadges: myBadges },
  };
}

export async function placeInColumn(db: PoolClient, task: any, col: string, position: number) {
  await db.query('UPDATE tasks SET position = position - 1 WHERE board_id = $1 AND col = $2 AND position > $3 AND id <> $4',
    [task.board_id, task.col, task.position, task.id]);
  const n = (await db.query('SELECT count(*)::int n FROM tasks WHERE board_id = $1 AND col = $2 AND id <> $3',
    [task.board_id, col, task.id])).rows[0].n;
  const pos = Math.max(0, Math.min(position, n));
  await db.query('UPDATE tasks SET position = position + 1 WHERE board_id = $1 AND col = $2 AND position >= $3 AND id <> $4',
    [task.board_id, col, pos, task.id]);
  return pos;
}

// GET /o/:slug/tasks/:taskId: panel detail tugas
tasksRouter.get('/o/:slug/tasks/:taskId', tenantRoute(async (req, res, t) => {
  const row = await loadTask(t, String(req.params.taskId));
  const history = (await t.db.query(
    `SELECT a.id, a.action, a.target_type, a.target_id, a.meta, a.created_at, u.id AS uid, u.display_name
       FROM activity_log a LEFT JOIN users u ON u.id = a.actor_id
      WHERE a.target_type = 'task' AND a.target_id = $1 ORDER BY a.id DESC LIMIT 10`, [row.id])).rows;
  const nudgesToday = (await t.db.query(
    `SELECT count(*)::int n FROM nudges WHERE task_id = $1 AND (created_at AT TIME ZONE 'Asia/Jakarta')::date = ${SQL_TODAY_WIB}`,
    [row.id])).rows[0].n;
  res.json({
    ...taskJson(row),
    history: history.map((h) => ({
      id: Number(h.id), actor: h.uid ? { id: h.uid, displayName: h.display_name } : null, action: h.action,
      targetType: h.target_type, targetId: h.target_id, meta: h.meta, createdAt: h.created_at,
    })),
    nudgesToday,
  });
}));

// POST /o/:slug/boards/:boardId/tasks
tasksRouter.post('/o/:slug/boards/:boardId/tasks', tenantRoute(async (req, res, t) => {
  t.requireRole('owner', 'admin', 'member');
  const body = parseBody(z.object({
    title: z.string().trim().min(1, 'Wajib diisi').max(140),
    description: z.string().max(2000).nullish(),
    size: z.enum(['S', 'M', 'L'], { message: 'Pilih S, M, atau L' }),
    assigneeId: z.string().uuid().nullish(),
    dueDate: DATE.nullish(),
    col: z.enum(COLS).default('ide'),
  }), req.body);
  const board = (await t.db.query('SELECT id FROM boards WHERE id = $1', [req.params.boardId])).rows[0];
  if (!board) throw new ApiError('NOT_FOUND');
  const pos = (await t.db.query('SELECT count(*)::int n FROM tasks WHERE board_id = $1 AND col = $2', [board.id, body.col])).rows[0].n;
  // assignee bukan anggota tenant ini -> FK komposit (org_id, assignee_id) menolak -> VALIDATION_FAILED
  const id = (await t.db.query(
    `INSERT INTO tasks (org_id, board_id, title, description, col, size, position, assignee_id, created_by, due_date)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
    [t.org.id, board.id, body.title, body.description ?? null, body.col, body.size, pos, body.assigneeId ?? null,
      t.userId, body.dueDate ?? null])).rows[0].id;
  await t.log({ action: 'task.created', targetType: 'task', targetId: id, meta: { title: body.title } });
  res.status(201).json(taskJson(await loadTask(t, id)));
}));

// PATCH /o/:slug/tasks/:taskId: ubah isi kartu
tasksRouter.patch('/o/:slug/tasks/:taskId', tenantRoute(async (req, res, t) => {
  t.requireRole('owner', 'admin', 'member');
  const body = parseBody(z.object({
    title: z.string().trim().min(1).max(140).optional(),
    description: z.string().max(2000).nullish(),
    size: z.enum(['S', 'M', 'L']).optional(),
    assigneeId: z.string().uuid().nullish(),
    dueDate: DATE.nullish(),
  }), req.body);
  const cur = await loadTask(t, String(req.params.taskId));
  await t.db.query(
    `UPDATE tasks SET
       title = COALESCE($2, title),
       description = CASE WHEN $3::boolean THEN $4 ELSE description END,
       size = COALESCE($5::task_size, size),
       assignee_id = CASE WHEN $6::boolean THEN $7::uuid ELSE assignee_id END,
       due_date = CASE WHEN $8::boolean THEN $9::date ELSE due_date END,
       updated_at = now()
     WHERE id = $1`,
    [cur.id, body.title ?? null, 'description' in body, body.description ?? null, body.size ?? null,
      'assigneeId' in body, body.assigneeId ?? null, 'dueDate' in body, body.dueDate ?? null]);
  res.json(taskJson(await loadTask(t, cur.id)));
}));

// DELETE /o/:slug/tasks/:taskId: owner, admin, atau pembuat kartu
tasksRouter.delete('/o/:slug/tasks/:taskId', tenantRoute(async (req, res, t) => {
  const cur = await loadTask(t, String(req.params.taskId));
  if (!['owner', 'admin'].includes(t.role) && cur.created_by !== t.userId) throw new ApiError('FORBIDDEN_ROLE');
  await t.db.query('DELETE FROM tasks WHERE id = $1', [cur.id]);
  await t.db.query('UPDATE tasks SET position = position - 1 WHERE board_id = $1 AND col = $2 AND position > $3',
    [cur.board_id, cur.col, cur.position]);
  await t.log({ action: 'task.deleted', targetType: 'task', targetId: cur.id, meta: { title: cur.title } });
  res.status(204).end();
}));

// POST /o/:slug/tasks/:taskId/move: geser kartu + bagi XP
tasksRouter.post('/o/:slug/tasks/:taskId/move', tenantRoute(async (req, res, t) => {
  t.requireRole('owner', 'admin', 'member');
  const body = parseBody(z.object({ col: z.enum(COLS), position: z.number().int().min(0) }), req.body);
  const cur = await loadTask(t, String(req.params.taskId));
  const pos = await placeInColumn(t.db, cur, body.col, body.position);

  const awards: Award[] = [];
  let owner: string | null = cur.assignee_id;
  const firstDone = body.col === 'beres' && cur.col !== 'beres' && !cur.done_at;
  if (firstDone) {
    // Aturan XP (lihat dokumen Kontrak API):
    // 1) hanya saat pertama kali masuk beres  2) kartu tanpa pemilik jadi milik yang memindahkan
    // 3) tepat waktu +20%, telat dipotong setengah  4) reviewer (review -> beres, bukan pemilik) +5
    owner = owner ?? t.userId;
    const base = SIZE_XP[cur.size as keyof typeof SIZE_XP];
    awards.push({ userId: owner, points: base, reason: 'task_done' });
    const onTime = await isOnTime(t.db, cur.due);
    if (onTime === true) awards.push({ userId: owner, points: Math.round(base * 0.2), reason: 'early_bonus' });
    if (onTime === false) awards.push({ userId: owner, points: -Math.round(base / 2), reason: 'late_penalty' });
    if (cur.col === 'review' && owner !== t.userId) awards.push({ userId: t.userId, points: 5, reason: 'review' });
  }

  const before = await xpTotals(t.db, t.org.id, t.userId);
  await t.db.query(
    `UPDATE tasks SET col = $2, position = $3, assignee_id = $4, updated_at = now(),
            done_at = CASE WHEN $5::boolean THEN now() ELSE done_at END
      WHERE id = $1`, [cur.id, body.col, pos, owner, firstDone]);
  await addAwards(t.db, t.org.id, cur.id, awards);
  await t.log({ action: 'task.moved', targetType: 'task', targetId: cur.id, meta: { from: cur.col, to: body.col, title: cur.title } });

  const xp = await xpResult(t, awards, before);
  res.json({ task: taskJson(await loadTask(t, cur.id)), xp });
}));
