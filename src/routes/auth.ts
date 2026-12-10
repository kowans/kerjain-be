import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { z } from 'zod';
import { withTx } from '../db';
import { ApiError } from '../lib/errors';
import { ah, parseBody } from '../lib/http';
import { requireAuth, signToken } from '../middleware/auth';

const COLORS = ['#CE8690', '#8DACBA', '#CCD2AB', '#c49a87', '#777F5D', '#A47864'];
const userJson = (u: any) => ({ id: u.id, email: u.email, displayName: u.display_name, avatarColor: u.avatar_color });

export const authRouter = Router();

authRouter.post('/register', ah(async (req, res) => {
  const body = parseBody(z.object({
    email: z.string().email('Format email belum benar'),
    password: z.string().min(8, 'Minimal 8 karakter'),
    displayName: z.string().trim().min(1, 'Wajib diisi').max(60),
  }), req.body);
  const hash = await bcrypt.hash(body.password, 10);
  const color = COLORS[Math.floor(Math.random() * COLORS.length)];
  const user = await withTx({}, async (db) => (await db.query(
    `INSERT INTO users (email, password_hash, display_name, avatar_color)
     VALUES ($1, $2, $3, $4) RETURNING *`,
    [body.email, hash, body.displayName, color],
  )).rows[0]);
  res.status(201).json({ token: signToken(user.id), user: userJson(user) });
}));

authRouter.post('/login', ah(async (req, res) => {
  const body = parseBody(z.object({ email: z.string(), password: z.string() }), req.body);
  const user = await withTx({}, async (db) =>
    (await db.query('SELECT * FROM users WHERE email = $1', [body.email])).rows[0]);
  // pesan sama untuk email atau password salah, supaya tidak membocorkan email terdaftar
  if (!user || !(await bcrypt.compare(body.password, user.password_hash))) throw new ApiError('INVALID_CREDENTIALS');
  res.json({ token: signToken(user.id), user: userJson(user) });
}));

authRouter.get('/me', requireAuth, ah(async (req, res) => {
  const out = await withTx({ userId: req.userId }, async (db) => {
    const u = (await db.query('SELECT * FROM users WHERE id = $1', [req.userId])).rows[0];
    if (!u) throw new ApiError('NOT_AUTHENTICATED');
    // RLS: tanpa app.org_id, memberships & organizations hanya menampilkan milik user ini
    const m = await db.query(
      `SELECT o.id, o.slug, o.name, o.plan, m.role
         FROM memberships m JOIN organizations o ON o.id = m.org_id
        WHERE m.user_id = $1 ORDER BY o.name`, [req.userId]);
    return {
      user: userJson(u),
      memberships: m.rows.map((r) => ({ org: { id: r.id, slug: r.slug, name: r.name, plan: r.plan }, role: r.role })),
    };
  });
  res.json(out);
}));
