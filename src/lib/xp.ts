import { PoolClient } from 'pg';
import { SQL_TODAY_WIB, SQL_WEEK_START } from './http';

export const SIZE_XP = { S: 10, M: 25, L: 50 } as const;
export const LEVELS = [
  { name: 'Staf Magang', min: 0 },
  { name: 'Staf Gercep', min: 100 },
  { name: 'Andalan Divisi', min: 300 },
  { name: 'Legenda Sekre', min: 700 },
] as const;

export function levelOf(total: number) {
  let i = 0;
  while (i + 1 < LEVELS.length && total >= LEVELS[i + 1].min) i++;
  const next = LEVELS[i + 1];
  return { name: LEVELS[i].name, min: LEVELS[i].min, nextName: next?.name ?? null, nextMin: next?.min ?? null };
}

export type XpReason = 'task_done' | 'early_bonus' | 'rescue' | 'review' | 'late_penalty';
export interface Award { userId: string; points: number; reason: XpReason }

export async function xpTotals(db: PoolClient, orgId: string, userId: string) {
  const r = await db.query(
    `SELECT COALESCE(SUM(points), 0)::int AS total,
            COALESCE(SUM(points) FILTER (WHERE created_at >= ${SQL_WEEK_START}), 0)::int AS week
       FROM xp_ledger WHERE org_id = $1 AND user_id = $2`, [orgId, userId]);
  return r.rows[0] as { total: number; week: number };
}

export async function addAwards(db: PoolClient, orgId: string, taskId: string | null, awards: Award[]) {
  for (const a of awards) {
    await db.query(
      'INSERT INTO xp_ledger (org_id, user_id, task_id, points, reason) VALUES ($1, $2, $3, $4, $5)',
      [orgId, a.userId, taskId, a.points, a.reason]);
  }
}

/**
 * Cek badge setelah XP diberikan. Mengembalikan kode badge yang BARU didapat.
 * Hanya jalan kalau paket punya fitur badges.
 */
export async function checkBadges(db: PoolClient, orgId: string, userId: string): Promise<string[]> {
  const q = async (sql: string) => (await db.query(sql, [orgId, userId])).rows[0];
  const earned: string[] = [];
  const onTime = `t.done_at IS NOT NULL AND t.due_date IS NOT NULL
                  AND (t.done_at AT TIME ZONE 'Asia/Jakarta')::date <= t.due_date`;

  if ((await q(`SELECT count(*)::int n FROM tasks t WHERE t.org_id = $1 AND t.assignee_id = $2 AND ${onTime}`)).n >= 3) earned.push('gercep');
  if ((await q(`SELECT count(*)::int n FROM tasks t WHERE t.org_id = $1 AND t.assignee_id = $2 AND t.done_at IS NOT NULL
                 AND extract(hour FROM t.done_at AT TIME ZONE 'Asia/Jakarta') < 4`)).n >= 1) earned.push('kalong');
  const last5 = await db.query(
    `SELECT (${onTime}) AS ok FROM tasks t WHERE t.org_id = $1 AND t.assignee_id = $2 AND t.done_at IS NOT NULL
      ORDER BY t.done_at DESC LIMIT 5`, [orgId, userId]);
  if (last5.rowCount === 5 && last5.rows.every((r) => r.ok)) earned.push('anti_molor');
  if ((await q(`SELECT count(*)::int n FROM xp_ledger WHERE org_id = $1 AND user_id = $2 AND reason = 'rescue'`)).n >= 1) earned.push('penyelamat');
  if ((await q(`SELECT count(*)::int n FROM xp_ledger WHERE org_id = $1 AND user_id = $2 AND reason = 'review'`)).n >= 10) earned.push('tukang_review');

  const fresh: string[] = [];
  for (const b of earned) {
    const r = await db.query(
      'INSERT INTO user_badges (org_id, user_id, badge) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING badge',
      [orgId, userId, b]);
    if (r.rowCount) fresh.push(b);
  }
  return fresh;
}

/** true kalau hari ini (WIB) belum melewati dueDate. */
export async function isOnTime(db: PoolClient, dueDate: string | null): Promise<boolean | null> {
  if (!dueDate) return null;
  const r = await db.query(`SELECT ${SQL_TODAY_WIB} <= $1::date AS ok`, [dueDate]);
  return r.rows[0].ok;
}
