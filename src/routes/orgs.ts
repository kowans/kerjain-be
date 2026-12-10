import { Router } from 'express';
import { z } from 'zod';
import { withTx } from '../db';
import { ah, parseBody, SQL_TODAY_WIB, SQL_WEEK_START } from '../lib/http';
import { tenantRoute } from '../middleware/tenant';

export const orgsRouter = Router();

const orgJson = (o: any, withInvite = false) => ({
  id: o.id, slug: o.slug, name: o.name, plan: o.plan, ...(withInvite ? { inviteCode: o.invite_code } : {}),
});

// POST /orgs: buat tenant baru, pembuat jadi owner (fungsi SECURITY DEFINER create_org)
orgsRouter.post('/orgs', ah(async (req, res) => {
  const body = parseBody(z.object({
    name: z.string().trim().min(3, 'Minimal 3 karakter').max(80),
    slug: z.string().regex(/^[a-z0-9-]{3,40}$/, 'Hanya huruf kecil, angka, dan tanda hubung (3 sampai 40)'),
  }), req.body);
  const out = await withTx({ userId: req.userId }, async (db) => {
    const id = (await db.query('SELECT create_org($1, $2) AS id', [body.name, body.slug])).rows[0].id;
    await db.query("SELECT set_config('app.org_id', $1, true)", [id]);
    const org = (await db.query('SELECT * FROM organizations WHERE id = $1', [id])).rows[0];
    await db.query(`INSERT INTO activity_log (org_id, actor_id, action) VALUES ($1, $2, 'member.joined')`, [id, req.userId]);
    return { org: orgJson(org, true), role: 'owner' };
  });
  res.status(201).json(out);
}));

// POST /orgs/join: gabung lewat kode undangan (fungsi join_org)
orgsRouter.post('/orgs/join', ah(async (req, res) => {
  const body = parseBody(z.object({ code: z.string().trim().min(3) }), req.body);
  const out = await withTx({ userId: req.userId }, async (db) => {
    const id = (await db.query('SELECT join_org($1) AS id', [body.code])).rows[0].id;
    await db.query("SELECT set_config('app.org_id', $1, true)", [id]);
    const r = (await db.query(
      `SELECT o.*, m.role, (m.joined_at = now()) AS is_new
         FROM organizations o JOIN memberships m ON m.org_id = o.id AND m.user_id = $2 WHERE o.id = $1`,
      [id, req.userId])).rows[0];
    // joined_at = now() (waktu mulai transaksi ini) berarti baris membership baru saja dibuat di transaksi ini
    if (r.is_new) {
      await db.query(`INSERT INTO activity_log (org_id, actor_id, action) VALUES ($1, $2, 'member.joined')`, [id, req.userId]);
    }
    return { org: orgJson(r), role: r.role };
  });
  res.json(out);
}));

// GET /o/:slug: beranda tenant
orgsRouter.get('/o/:slug', tenantRoute(async (_req, res, t) => {
  const q = (sql: string, params: unknown[] = []) => t.db.query(sql, params);
  const features = (await q('SELECT features FROM plan_limits WHERE plan = $1', [t.org.plan])).rows[0].features;
  const next = (await q(
    `SELECT id, event_name, event_date::text, (event_date - ${SQL_TODAY_WIB}) AS days_left
       FROM boards WHERE archived_at IS NULL AND event_date >= ${SQL_TODAY_WIB}
      ORDER BY event_date LIMIT 1`)).rows[0];
  const myTasks = (await q(
    `SELECT id, board_id, title, col, size, due_date::text,
            (due_date IS NOT NULL AND due_date <= ${SQL_TODAY_WIB} + 1) AS hot
       FROM tasks WHERE assignee_id = $1 AND col <> 'beres'
      ORDER BY due_date NULLS LAST LIMIT 5`, [t.userId])).rows;
  // PENTING: policy RLS memberships juga mengizinkan baris keanggotaan user sendiri di org lain
  // (dipakai /auth/me), jadi query memberships di route tenant WAJIB menambah m.org_id = org aktif.
  const top3 = (await q(
    `SELECT u.id, u.display_name, u.avatar_color, COALESCE(SUM(x.points), 0)::int AS xp
       FROM memberships m JOIN users u ON u.id = m.user_id
       LEFT JOIN xp_ledger x ON x.user_id = m.user_id AND x.created_at >= ${SQL_WEEK_START}
      WHERE m.org_id = $1
      GROUP BY u.id ORDER BY xp DESC, u.display_name LIMIT 3`, [t.org.id])).rows;
  const unread = (await q(
    'SELECT count(*)::int AS n FROM nudges WHERE to_user = $1 AND read_at IS NULL', [t.userId])).rows[0].n;

  res.json({
    org: orgJson(t.org),
    myRole: t.role,
    features,
    nextEvent: next ? { boardId: next.id, eventName: next.event_name, eventDate: next.event_date, daysLeft: next.days_left } : null,
    myTasks: myTasks.map((r) => ({ id: r.id, boardId: r.board_id, title: r.title, col: r.col, size: r.size, dueDate: r.due_date, hot: r.hot })),
    top3: top3.map((r, i) => ({ rank: i + 1, user: { id: r.id, displayName: r.display_name, avatarColor: r.avatar_color }, xp: r.xp })),
    unreadNotifications: unread,
  });
}));

