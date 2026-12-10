import { Router } from 'express';
import { z } from 'zod';
import { ApiError } from '../lib/errors';
import { parseBody, SQL_TODAY_WIB } from '../lib/http';
import { addAwards, Award, xpTotals } from '../lib/xp';
import { tenantRoute } from '../middleware/tenant';
import { loadTask, placeInColumn, taskJson, xpResult } from './tasks';

/** Lempar/Tangkap tugas, Colek, dan panel notifikasi (lonceng). */
export const helpRouter = Router();

const NUDGE_PER_DAY = 3;
const RESCUE_XP = 10;
const NUDGE_MESSAGES = [
  'Kartu ini kangen kamu. "{t}" masih di {c}.',
  'Deadline-nya udah ngetuk pintu. "{t}" gimana kabarnya?',
  'Panitia lain nungguin "{t}", semangat!',
  '"{t}" lagi nunggu disentuh. Sedikit-sedikit juga boleh.',
  'Psst, "{t}" belum pindah kolom dari tadi.',
];
const COL_LABEL: Record<string, string> = {
  ide: 'Ide', dikerjain: 'Dikerjain', review: 'Review', beres: 'Beres', butuh_bantuan: 'Butuh Bantuan',
};

const countInCol = async (db: any, boardId: string, col: string, exceptId: string) =>
  (await db.query('SELECT count(*)::int n FROM tasks WHERE board_id = $1 AND col = $2 AND id <> $3', [boardId, col, exceptId])).rows[0].n as number;

// POST /o/:slug/tasks/:taskId/throw: pindah ke butuh_bantuan, pemilik tetap tercatat, tanpa notifikasi
helpRouter.post('/o/:slug/tasks/:taskId/throw', tenantRoute(async (req, res, t) => {
  t.requireRole('owner', 'admin', 'member');
  const body = parseBody(z.object({ note: z.string().trim().max(200).optional() }), req.body ?? {});
  const cur = await loadTask(t, String(req.params.taskId));
  if (cur.col === 'beres') throw new ApiError('VALIDATION_FAILED', 'Tugas yang sudah beres tidak perlu dilempar.');
  if (cur.col === 'butuh_bantuan') throw new ApiError('VALIDATION_FAILED', 'Tugas ini sudah ada di Butuh Bantuan.');
  // taruh di urutan paling bawah kolom Butuh Bantuan
  const pos = await placeInColumn(t.db, cur, 'butuh_bantuan', await countInCol(t.db, cur.board_id, 'butuh_bantuan', cur.id));
  await t.db.query('UPDATE tasks SET col = $2, position = $3, updated_at = now() WHERE id = $1', [cur.id, 'butuh_bantuan', pos]);
  await t.log({ action: 'task.thrown', targetType: 'task', targetId: cur.id,
    meta: { from: cur.col, title: cur.title, note: body.note || undefined } });
  res.json(taskJson(await loadTask(t, cur.id)));
}));

// POST /o/:slug/tasks/:taskId/catch: ambil alih kartu dari butuh_bantuan, +10 XP rescue
helpRouter.post('/o/:slug/tasks/:taskId/catch', tenantRoute(async (req, res, t) => {
  t.requireRole('owner', 'admin', 'member');
  const cur = await loadTask(t, String(req.params.taskId));
  // kunci baris supaya dua orang yang menangkap bersamaan tidak sama-sama dapat XP
  await t.db.query('SELECT 1 FROM tasks WHERE id = $1 FOR UPDATE', [cur.id]);
  const fresh = await loadTask(t, cur.id);
  if (fresh.col !== 'butuh_bantuan') throw new ApiError('VALIDATION_FAILED', 'Tugas ini tidak sedang di kolom Butuh Bantuan.');
  if (fresh.assignee_id === t.userId) throw new ApiError('VALIDATION_FAILED', 'Tidak bisa menangkap tugas milik sendiri.');

  const before = await xpTotals(t.db, t.org.id, t.userId);
  const pos = await placeInColumn(t.db, fresh, 'dikerjain', 0);
  await t.db.query('UPDATE tasks SET col = $2, position = $3, assignee_id = $4, updated_at = now() WHERE id = $1',
    [fresh.id, 'dikerjain', pos, t.userId]);
  const awards: Award[] = [{ userId: t.userId, points: RESCUE_XP, reason: 'rescue' }];
  await addAwards(t.db, t.org.id, fresh.id, awards);
  await t.log({ action: 'task.caught', targetType: 'task', targetId: fresh.id,
    meta: { title: fresh.title, previousAssignee: fresh.assignee_id } });
  const xp = await xpResult(t, awards, before);
  res.json({ task: taskJson(await loadTask(t, fresh.id)), xp });
}));

// POST /o/:slug/tasks/:taskId/nudge: colek pemilik kartu, maksimal 3 per kartu per hari (WIB)
helpRouter.post('/o/:slug/tasks/:taskId/nudge', tenantRoute(async (req, res, t) => {
  t.requireRole('owner', 'admin', 'member');
  const body = parseBody(z.object({ message: z.string().trim().max(200).optional() }), req.body ?? {});
  const cur = await loadTask(t, String(req.params.taskId));
  if (!cur.assignee_id) throw new ApiError('VALIDATION_FAILED', 'Kartu ini belum punya pemilik.');
  if (cur.col === 'beres') throw new ApiError('VALIDATION_FAILED', 'Kartu ini sudah beres.');
  if (cur.assignee_id === t.userId) throw new ApiError('VALIDATION_FAILED', 'Tidak bisa mencolek diri sendiri.');

  await t.db.query('SELECT 1 FROM tasks WHERE id = $1 FOR UPDATE', [cur.id]); // hitungan batas tidak balapan
  const today = (await t.db.query(
    `SELECT count(*)::int n FROM nudges WHERE task_id = $1 AND (created_at AT TIME ZONE 'Asia/Jakarta')::date = ${SQL_TODAY_WIB}`,
    [cur.id])).rows[0].n as number;
  if (today >= NUDGE_PER_DAY) {
    throw new ApiError('NUDGE_LIMIT', 'Kartu ini sudah dicolek 3 kali hari ini. Kasih napas dulu ya.', { limit: NUDGE_PER_DAY });
  }
  const message = body.message || NUDGE_MESSAGES[Math.floor(Math.random() * NUDGE_MESSAGES.length)]
    .replace('{t}', cur.title).replace('{c}', COL_LABEL[cur.col]);
  const n = (await t.db.query(
    `INSERT INTO nudges (org_id, task_id, from_user, to_user, message) VALUES ($1, $2, $3, $4, $5)
     RETURNING id, created_at`, [t.org.id, cur.id, t.userId, cur.assignee_id, message])).rows[0];
  await t.log({ action: 'nudge.sent', targetType: 'task', targetId: cur.id, meta: { to: cur.assignee_id, title: cur.title } });
  const users = (await t.db.query('SELECT id, display_name, avatar_color FROM users WHERE id = ANY($1)',
    [[t.userId, cur.assignee_id]])).rows;
  const brief = (id: string) => { const u = users.find((x) => x.id === id); return { id, displayName: u.display_name, avatarColor: u.avatar_color }; };
  res.status(201).json({
    id: Number(n.id), taskId: cur.id, from: brief(t.userId), to: brief(cur.assignee_id), message,
    remainingToday: NUDGE_PER_DAY - today - 1, createdAt: n.created_at,
  });
}));

// GET /o/:slug/notifications?unread=true: colek untuk saya, terbaru dulu, maks 30
helpRouter.get('/o/:slug/notifications', tenantRoute(async (req, res, t) => {
  const unreadOnly = req.query.unread === 'true';
  const rows = (await t.db.query(
    `SELECT n.id, n.message, n.created_at, n.read_at, u.id AS uid, u.display_name, u.avatar_color,
            tk.id AS tid, tk.title, tk.board_id
       FROM nudges n
       JOIN users u ON u.id = n.from_user
       JOIN tasks tk ON tk.id = n.task_id
      WHERE n.to_user = $1 AND ($2::boolean = false OR n.read_at IS NULL)
      ORDER BY n.id DESC LIMIT 30`, [t.userId, unreadOnly])).rows;
  const unreadCount = (await t.db.query(
    'SELECT count(*)::int n FROM nudges WHERE to_user = $1 AND read_at IS NULL', [t.userId])).rows[0].n;
  res.json({
    unreadCount,
    items: rows.map((r) => ({
      id: Number(r.id), type: 'nudge',
      from: { id: r.uid, displayName: r.display_name, avatarColor: r.avatar_color },
      task: { id: r.tid, title: r.title, boardId: r.board_id },
      message: r.message, createdAt: r.created_at, readAt: r.read_at,
    })),
  });
}));

// POST /o/:slug/notifications/read  { ids: [..] } atau { all: true }
helpRouter.post('/o/:slug/notifications/read', tenantRoute(async (req, res, t) => {
  const body = parseBody(z.object({
    ids: z.array(z.number().int().positive()).max(100).optional(),
    all: z.boolean().optional(),
  }).refine((b) => b.all === true || (b.ids && b.ids.length > 0), { message: 'Isi ids atau all: true', path: ['ids'] }), req.body);
  // hanya colek milik sendiri yang bisa ditandai, walaupun id milik orang lain dikirim
  await t.db.query(
    `UPDATE nudges SET read_at = now()
      WHERE to_user = $1 AND read_at IS NULL AND ($2::boolean OR id = ANY($3::bigint[]))`,
    [t.userId, body.all === true, body.ids ?? []]);
  res.status(204).end();
}));
