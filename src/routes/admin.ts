import { Router } from 'express';
import { z } from 'zod';
import { ApiError } from '../lib/errors';
import { parseBody } from '../lib/http';
import { Tenant, tenantRoute } from '../middleware/tenant';

// Pengaturan organisasi, ganti paket (simulasi), dan activity log.
export const adminRouter = Router();

async function settingsJson(t: Tenant) {
  const r = (await t.db.query(
    `SELECT o.*, pl.max_boards, pl.max_members, pl.log_days, pl.features,
            (SELECT count(*)::int FROM boards WHERE archived_at IS NULL) AS boards_used,
            (SELECT count(*)::int FROM memberships WHERE org_id = o.id) AS members_used
       FROM organizations o JOIN plan_limits pl ON pl.plan = o.plan WHERE o.id = $1`, [t.org.id])).rows[0];
  const canSeeInvite = ['owner', 'admin'].includes(t.role);
  return {
    org: { id: r.id, slug: r.slug, name: r.name, plan: r.plan, ...(canSeeInvite ? { inviteCode: r.invite_code } : {}) },
    usage: { boards: { used: r.boards_used, limit: r.max_boards }, members: { used: r.members_used, limit: r.max_members } },
    plan: { name: r.plan, logDays: r.log_days, features: r.features },
  };
}

adminRouter.get('/o/:slug/settings', tenantRoute(async (_req, res, t) => {
  res.json(await settingsJson(t));
}));

adminRouter.patch('/o/:slug/settings', tenantRoute(async (req, res, t) => {
  t.requireRole('owner');
  const body = parseBody(z.object({
    name: z.string().trim().min(3, 'Minimal 3 karakter').max(80).optional(),
    rotateInviteCode: z.boolean().optional(),
  }), req.body);
  await t.db.query(
    `UPDATE organizations SET
       name = COALESCE($2, name),
       invite_code = CASE WHEN $3 THEN upper(left(slug, 6)) || '-' || upper(substr(md5(random()::text), 1, 4)) ELSE invite_code END
     WHERE id = $1`, [t.org.id, body.name ?? null, body.rotateInviteCode === true]);
  if (body.name || body.rotateInviteCode) {
    await t.log({ action: 'org.updated', targetType: 'org', targetId: t.org.id, meta: { name: body.name ?? undefined, inviteRotated: body.rotateInviteCode === true || undefined } });
  }
  if (body.name) t.org.name = body.name;
  res.json(await settingsJson(t));
}));

// PUT /o/:slug/plan: simulasi upgrade/downgrade tanpa pembayaran (untuk demo kuota)
adminRouter.put('/o/:slug/plan', tenantRoute(async (req, res, t) => {
  t.requireRole('owner');
  const body = parseBody(z.object({ plan: z.enum(['free', 'pro', 'kampus']) }), req.body);
  await t.db.query('SELECT 1 FROM organizations WHERE id = $1 FOR UPDATE', [t.org.id]); // cegah balapan dengan buat board/join
  const cur = await settingsJson(t);
  const target = (await t.db.query('SELECT * FROM plan_limits WHERE plan = $1', [body.plan])).rows[0];
  if (target.max_boards !== null && cur.usage.boards.used > target.max_boards) {
    throw new ApiError('QUOTA_BOARDS',
      `Board aktif ada ${cur.usage.boards.used}, paket ${body.plan} hanya boleh ${target.max_boards}. Arsipkan dulu sebagian.`,
      { used: cur.usage.boards.used, limit: target.max_boards, plan: body.plan },
      { action: 'quota.blocked', meta: { code: 'QUOTA_BOARDS', downgradeTo: body.plan } });
  }
  if (cur.usage.members.used > target.max_members) {
    throw new ApiError('QUOTA_MEMBERS',
      `Anggota ada ${cur.usage.members.used}, paket ${body.plan} hanya boleh ${target.max_members}.`,
      { used: cur.usage.members.used, limit: target.max_members, plan: body.plan },
      { action: 'quota.blocked', meta: { code: 'QUOTA_MEMBERS', downgradeTo: body.plan } });
  }
  await t.db.query('UPDATE organizations SET plan = $2 WHERE id = $1', [t.org.id, body.plan]);
  if (body.plan !== t.org.plan) await t.log({ action: 'plan.changed', targetType: 'org', targetId: t.org.id, meta: { from: t.org.plan, to: body.plan } });
  t.org.plan = body.plan;
  res.json(await settingsJson(t));
}));

// GET /o/:slug/log?limit=50&cursor=<id>&action=<action>
adminRouter.get('/o/:slug/log', tenantRoute(async (req, res, t) => {
  const { limit, cursor } = parseBody(z.object({
    limit: z.coerce.number().int().min(1).max(100).default(50),
    cursor: z.coerce.number().int().positive().optional(),
  }), { limit: req.query.limit, cursor: req.query.cursor });
  const action = typeof req.query.action === 'string' && req.query.action ? req.query.action : null;
  const rows = (await t.db.query(
    `SELECT a.*, u.display_name FROM activity_log a LEFT JOIN users u ON u.id = a.actor_id
      WHERE a.created_at >= now() - make_interval(days => (SELECT log_days FROM plan_limits WHERE plan = $1))
        AND ($2::bigint IS NULL OR a.id < $2)
        AND ($3::text IS NULL OR a.action = $3)
      ORDER BY a.id DESC LIMIT $4`, [t.org.plan, cursor, action, limit])).rows;
  res.json({
    items: rows.map((r) => ({
      id: Number(r.id), actor: r.actor_id ? { id: r.actor_id, displayName: r.display_name } : null, action: r.action,
      targetType: r.target_type, targetId: r.target_id, meta: r.meta, createdAt: r.created_at,
    })),
    nextCursor: rows.length === limit ? Number(rows[rows.length - 1].id) : null,
  });
}));
