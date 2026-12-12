/**
 * Tes end-to-end semua endpoint di openapi.yaml (36 operasi), termasuk kasus gagal:
 * role, kuota, isolasi tenant, validasi, balapan (request bersamaan), dan RLS langsung di database.
 *
 * Cara pakai (server harus sudah jalan, misalnya `npm run dev` di terminal lain):
 *   npm run test:e2e
 * Skrip ini MENGHAPUS dan mengisi ulang database lewat `npm run db:reset` sebelum mulai.
 * Jangan arahkan ke database yang datanya mau disimpan.
 *
 * Env yang dipakai (dibaca dari .env): PORT, DATABASE_URL, ADMIN_DATABASE_URL, DEMO_MODE.
 * Opsional: E2E_BASE_URL (default http://localhost:$PORT/api), E2E_RECORD=<file.json> untuk menyimpan semua respons.
 */
import 'dotenv/config';
import { execSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';

const BASE = process.env.E2E_BASE_URL ?? `http://localhost:${process.env.PORT ?? 4000}/api`;
const DEMO = process.env.DEMO_MODE === 'true';

// ---------------------------------------------------------------- data seed
const U = {
  rara: '0b1c2d3e-0000-4000-8000-000000000001', sinta: '51000000-0000-4000-8000-000000000001',
  bima: 'b1000000-0000-4000-8000-000000000001', danu: 'd1000000-0000-4000-8000-000000000001',
  andi: 'a1000000-0000-4000-8000-000000000001', maya: '4a000000-0000-4000-8000-000000000001',
};
const ORG = { fesbud: '7c1e9a40-0000-4000-8000-0000000000b2', hima: 'a90f0000-0000-4000-8000-0000000000c3' };
const FB = 'd4e50000-0000-4000-8000-000000000010';   // fesbud: Acara Utama
const FB2 = 'd4e50000-0000-4000-8000-000000000011';  // fesbud: Sponsorship
const HB = 'e1000000-0000-4000-8000-000000000001';   // hima: Proker Desember
const HB2 = 'e1000000-0000-4000-8000-000000000002';  // hima: Makrab
const T = (n: number) => `70000000-0000-4000-8000-00000000000${n}`;
const H = (n: number) => `71000000-0000-4000-8000-00000000000${n}`;
const NO_SUCH = '9f020000-0000-4000-8000-000000000099';

// ---------------------------------------------------------------- 36 operasi kontrak
const OPS = [
  'POST /auth/register', 'POST /auth/login', 'GET /auth/me', 'POST /orgs', 'POST /orgs/join', 'GET /o/{slug}',
  'GET /o/{slug}/boards', 'POST /o/{slug}/boards', 'GET /o/{slug}/boards/{boardId}', 'PATCH /o/{slug}/boards/{boardId}',
  'POST /o/{slug}/boards/{boardId}/tasks', 'GET /o/{slug}/tasks/{taskId}', 'PATCH /o/{slug}/tasks/{taskId}',
  'DELETE /o/{slug}/tasks/{taskId}', 'POST /o/{slug}/tasks/{taskId}/move', 'POST /o/{slug}/tasks/{taskId}/throw',
  'POST /o/{slug}/tasks/{taskId}/catch', 'POST /o/{slug}/tasks/{taskId}/nudge', 'GET /o/{slug}/notifications',
  'POST /o/{slug}/notifications/read', 'GET /o/{slug}/leaderboard', 'GET /o/{slug}/members',
  'GET /o/{slug}/members/{userId}', 'PATCH /o/{slug}/members/{userId}', 'DELETE /o/{slug}/members/{userId}',
  'GET /o/{slug}/settings', 'PATCH /o/{slug}/settings', 'PUT /o/{slug}/plan', 'GET /o/{slug}/log',
  'GET /o/{slug}/radar', 'GET /o/{slug}/_demo/inspector',
  'GET /o/{slug}/boards/{boardId}/guest-link', 'POST /o/{slug}/boards/{boardId}/guest-link',
  'DELETE /o/{slug}/boards/{boardId}/guest-link', 'GET /guest/{token}', 'GET /o/{slug}/boards/{boardId}/recap',
] as const;
type Op = (typeof OPS)[number] | 'EXTRA';

// ---------------------------------------------------------------- mini test runner
interface Res { status: number; body: any }
const results: { op: string; name: string; ok: boolean; err?: string }[] = [];
const recorded: { op: string; status: number; body: any }[] = [];
let current: { op: string; name: string } = { op: '', name: '' };

class Fail extends Error {}
function expect(cond: unknown, msg: string): asserts cond { if (!cond) throw new Fail(msg); }
function eq(actual: unknown, expected: unknown, what: string) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a !== e) throw new Fail(`${what}: dapat ${a}, harusnya ${e}`);
}
function status(r: Res, code: number, errCode?: string) {
  if (r.status !== code || (errCode && r.body?.error?.code !== errCode)) {
    throw new Fail(`status ${r.status} ${JSON.stringify(r.body).slice(0, 200)}, harusnya ${code}${errCode ? ' ' + errCode : ''}`);
  }
}

async function test(op: Op, name: string, fn: () => Promise<void>) {
  current = { op, name };
  try { await fn(); results.push({ op, name, ok: true }); }
  catch (e: any) { results.push({ op, name, ok: false, err: e instanceof Fail ? e.message : String(e?.stack ?? e) }); }
}

async function api(op: Op, token: string | null, method: string, path: string, body?: unknown, raw?: string): Promise<Res> {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined || raw !== undefined) headers['Content-Type'] = 'application/json';
  const r = await fetch(BASE + path, { method, headers, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
  const text = await r.text();
  let parsed: any = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
  recorded.push({ op, status: r.status, body: parsed });
  return { status: r.status, body: parsed };
}

const todayWib = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
const addDays = (d: string, n: number) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86400e3);

// ---------------------------------------------------------------- helper DB
let admin: Client | null = null;
async function sql(q: string, p: unknown[] = []) {
  if (!admin) throw new Fail('ADMIN_DATABASE_URL tidak diisi, tes ini butuh akses admin');
  return (await admin.query(q, p)).rows;
}
async function columnsContiguous(boardId: string) {
  const rows = await sql(`SELECT col, array_agg(position ORDER BY position) AS p FROM tasks WHERE board_id = $1 GROUP BY col`, [boardId]);
  for (const r of rows) eq(r.p, r.p.map((_: number, i: number) => i), `urutan kolom ${r.col}`);
}

// ================================================================= main
async function main() {
  console.log(`Kerjain e2e -> ${BASE}\n`);
  if (!process.env.ADMIN_DATABASE_URL) throw new Error('ADMIN_DATABASE_URL belum diisi di .env');
  try { await fetch(BASE + '/auth/me'); } catch { throw new Error(`Server tidak bisa dihubungi di ${BASE}. Jalankan "npm run dev" dulu.`); }

  execSync('npx tsx scripts/db.ts reset', { cwd: join(__dirname, '..'), stdio: 'ignore', shell: true as any });
  admin = new Client({ connectionString: process.env.ADMIN_DATABASE_URL });
  await admin.connect();
  const today = todayWib();

  const login = async (who: string) => (await api('POST /auth/login', null, 'POST', '/auth/login',
    { email: `${who}@kerjain.test`, password: 'kerjain123' })).body.token as string;
  const tk: Record<string, string> = {};
  for (const n of Object.keys(U)) tk[n] = await login(n);
  const { rara, sinta, bima, danu, andi, maya } = tk;

  // ================================================== AUTH
  let newbie = '';
  await test('POST /auth/register', 'daftar akun baru -> 201 + token', async () => {
    const r = await api('POST /auth/register', null, 'POST', '/auth/register', { email: 'baru@kerjain.test', password: 'rahasia123', displayName: 'Anak Baru' });
    status(r, 201); expect(r.body.token && r.body.user.id, 'token/user kosong');
    eq(r.body.user.email, 'baru@kerjain.test', 'email'); expect(!('passwordHash' in r.body.user) && !('password_hash' in r.body.user), 'hash bocor');
    newbie = r.body.token;
  });
  await test('POST /auth/register', 'email sudah dipakai -> 409 EMAIL_TAKEN', async () => {
    status(await api('POST /auth/register', null, 'POST', '/auth/register', { email: 'rara@kerjain.test', password: 'rahasia123', displayName: 'X' }), 409, 'EMAIL_TAKEN');
  });
  await test('POST /auth/register', 'email beda huruf besar tetap dianggap sama -> 409', async () => {
    status(await api('POST /auth/register', null, 'POST', '/auth/register', { email: 'RARA@Kerjain.test', password: 'rahasia123', displayName: 'X' }), 409, 'EMAIL_TAKEN');
  });
  await test('POST /auth/register', 'email/password/nama salah -> 400 dengan details.fields', async () => {
    const r = await api('POST /auth/register', null, 'POST', '/auth/register', { email: 'bukan-email', password: '123', displayName: '' });
    status(r, 400, 'VALIDATION_FAILED');
    for (const f of ['email', 'password', 'displayName']) expect(r.body.error.details?.fields?.[f], `field ${f} tidak disebut`);
  });
  await test('EXTRA', 'body bukan JSON -> 400 VALIDATION_FAILED (bukan 500)', async () => {
    status(await api('EXTRA', null, 'POST', '/auth/register', undefined, '{"email":'), 400, 'VALIDATION_FAILED');
  });

  await test('POST /auth/login', 'login benar -> 200 + token', async () => {
    const r = await api('POST /auth/login', null, 'POST', '/auth/login', { email: 'sinta@kerjain.test', password: 'kerjain123' });
    status(r, 200); eq(r.body.user.id, U.sinta, 'user id');
  });
  await test('POST /auth/login', 'email huruf besar tetap bisa login', async () => {
    status(await api('POST /auth/login', null, 'POST', '/auth/login', { email: 'SINTA@kerjain.test', password: 'kerjain123' }), 200);
  });
  await test('POST /auth/login', 'password salah -> 401 INVALID_CREDENTIALS', async () => {
    status(await api('POST /auth/login', null, 'POST', '/auth/login', { email: 'sinta@kerjain.test', password: 'salah' }), 401, 'INVALID_CREDENTIALS');
  });
  await test('POST /auth/login', 'email tidak terdaftar -> pesan sama (tidak bocor)', async () => {
    const a = await api('POST /auth/login', null, 'POST', '/auth/login', { email: 'hantu@kerjain.test', password: 'x' });
    const b = await api('POST /auth/login', null, 'POST', '/auth/login', { email: 'sinta@kerjain.test', password: 'x' });
    status(a, 401, 'INVALID_CREDENTIALS'); eq(a.body.error.message, b.body.error.message, 'pesan');
  });
  await test('POST /auth/login', 'body kosong -> 400', async () => {
    status(await api('POST /auth/login', null, 'POST', '/auth/login', {}), 400, 'VALIDATION_FAILED');
  });

  await test('GET /auth/me', 'rara melihat 2 organisasinya dengan role masing-masing', async () => {
    const r = await api('GET /auth/me', rara, 'GET', '/auth/me'); status(r, 200);
    eq(r.body.memberships.map((m: any) => `${m.org.slug}:${m.role}`).sort(), ['fesbud-2026:member', 'hima-if:admin'], 'memberships');
  });
  await test('GET /auth/me', 'akun baru belum punya organisasi', async () => {
    const r = await api('GET /auth/me', newbie, 'GET', '/auth/me'); status(r, 200); eq(r.body.memberships, [], 'memberships');
  });
  await test('GET /auth/me', 'tanpa token -> 401', async () => {
    status(await api('GET /auth/me', null, 'GET', '/auth/me'), 401, 'NOT_AUTHENTICATED');
  });
  await test('GET /auth/me', 'token rusak / ditandatangani secret lain -> 401', async () => {
    status(await api('GET /auth/me', 'abc.def.ghi', 'GET', '/auth/me'), 401, 'NOT_AUTHENTICATED');
    const [h, p] = rara.split('.');
    status(await api('GET /auth/me', `${h}.${p}.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA`, 'GET', '/auth/me'), 401, 'NOT_AUTHENTICATED');
  });
  await test('EXTRA', 'route tidak ada -> 404 NOT_FOUND', async () => {
    status(await api('EXTRA', rara, 'GET', '/tidak-ada'), 404, 'NOT_FOUND');
  });

  // ================================================== ORGS
  let tesInvite = '';
  await test('POST /orgs', 'buat organisasi -> 201, pembuat jadi owner, paket free', async () => {
    const r = await api('POST /orgs', newbie, 'POST', '/orgs', { name: 'Panitia Tes', slug: 'panitia-tes' });
    status(r, 201); eq([r.body.role, r.body.org.plan], ['owner', 'free'], 'role/plan'); expect(r.body.org.inviteCode, 'inviteCode kosong');
    tesInvite = r.body.org.inviteCode;
  });
  await test('POST /orgs', 'slug sudah dipakai -> 409 SLUG_TAKEN', async () => {
    status(await api('POST /orgs', newbie, 'POST', '/orgs', { name: 'Tiruan', slug: 'fesbud-2026' }), 409, 'SLUG_TAKEN');
  });
  await test('POST /orgs', 'slug/nama tidak valid -> 400', async () => {
    const r = await api('POST /orgs', newbie, 'POST', '/orgs', { name: 'ab', slug: 'Ada Spasi!' });
    status(r, 400, 'VALIDATION_FAILED'); expect(r.body.error.details.fields.slug && r.body.error.details.fields.name, 'fields');
  });
  await test('POST /orgs', 'tanpa token -> 401', async () => {
    status(await api('POST /orgs', null, 'POST', '/orgs', { name: 'Tanpa Login', slug: 'tanpa-login' }), 401, 'NOT_AUTHENTICATED');
  });

  await test('POST /orgs/join', 'maya gabung fesbud lewat kode (huruf kecil juga bisa) -> member', async () => {
    const r = await api('POST /orgs/join', maya, 'POST', '/orgs/join', { code: 'fesbud-7q2k' });
    status(r, 200); eq([r.body.org.slug, r.body.role], ['fesbud-2026', 'member'], 'org/role');
    expect(!('inviteCode' in r.body.org), 'kode undangan ikut terkirim ke member');
  });
  await test('POST /orgs/join', 'sudah anggota -> 200 dengan role lama, tidak dobel', async () => {
    const r = await api('POST /orgs/join', danu, 'POST', '/orgs/join', { code: 'FESBUD-7Q2K' });
    status(r, 200); eq(r.body.role, 'owner', 'role lama');
    const n = await sql(`SELECT count(*)::int n FROM memberships WHERE org_id = $1 AND user_id = $2`, [ORG.fesbud, U.danu]);
    eq(n[0].n, 1, 'jumlah baris membership');
    const logs = await sql(`SELECT count(*)::int n FROM activity_log WHERE org_id = $1 AND actor_id = $2 AND action = 'member.joined'`, [ORG.fesbud, U.danu]);
    eq(logs[0].n, 0, 'member.joined tercatat padahal tidak ada yang bergabung');
  });
  await test('POST /orgs/join', 'kode salah -> 404 INVITE_NOT_FOUND; kosong -> 400', async () => {
    status(await api('POST /orgs/join', maya, 'POST', '/orgs/join', { code: 'NGAWUR-0000' }), 404, 'INVITE_NOT_FOUND');
    status(await api('POST /orgs/join', maya, 'POST', '/orgs/join', {}), 400, 'VALIDATION_FAILED');
  });
  // isi panitia-tes sampai 15 anggota (batas free)
  const fillers: string[] = [];
  for (let i = 1; i <= 15; i++) {
    const r = await api('EXTRA', null, 'POST', '/auth/register', { email: `isi${i}@kerjain.test`, password: 'rahasia123', displayName: `Isi ${i}` });
    fillers.push(r.body.token);
  }
  await test('POST /orgs/join', 'anggota ke-16 di paket free -> 403 QUOTA_MEMBERS', async () => {
    for (let i = 0; i < 14; i++) status(await api('POST /orgs/join', fillers[i], 'POST', '/orgs/join', { code: tesInvite }), 200);
    status(await api('POST /orgs/join', fillers[14], 'POST', '/orgs/join', { code: tesInvite }), 403, 'QUOTA_MEMBERS');
  });
  await test('POST /orgs/join', 'organisasi penuh tapi yang join sudah anggota -> tetap 200', async () => {
    status(await api('POST /orgs/join', fillers[0], 'POST', '/orgs/join', { code: tesInvite }), 200);
  });

  await test('GET /o/{slug}', 'beranda danu di fesbud: role, fitur, countdown, top3, colek', async () => {
    const r = await api('GET /o/{slug}', danu, 'GET', '/o/fesbud-2026'); status(r, 200);
    eq([r.body.myRole, r.body.features.radar, r.body.nextEvent?.boardId], ['owner', false, FB], 'role/fitur/board');
    eq(r.body.nextEvent.daysLeft, daysBetween(today, '2026-12-22'), 'daysLeft');
    eq(r.body.top3.length, 3, 'top3'); expect(typeof r.body.unreadNotifications === 'number', 'unread');
    expect(r.body.myTasks.every((x: any) => x.col !== 'beres'), 'tugas beres ikut di myTasks');
  });
  await test('GET /o/{slug}', 'XP tenant lain tidak ikut di top3 (rara di 2 tenant)', async () => {
    const r = await api('GET /o/{slug}', rara, 'GET', '/o/hima-if'); status(r, 200);
    eq(r.body.myRole, 'admin', 'role');
    const own = await sql(`SELECT COALESCE(sum(points),0)::int s FROM xp_ledger WHERE org_id = $1 AND user_id = $2`, [ORG.hima, U.rara]);
    const me = r.body.top3.find((x: any) => x.user.id === U.rara);
    expect(me, 'rara tidak ada di top3'); eq(me.xp, own[0].s, 'XP rara di HIMA');
  });
  await test('GET /o/{slug}', 'bukan anggota / slug tidak ada -> 404', async () => {
    status(await api('GET /o/{slug}', sinta, 'GET', '/o/hima-if'), 404, 'NOT_FOUND');
    status(await api('GET /o/{slug}', sinta, 'GET', '/o/tidak-ada'), 404, 'NOT_FOUND');
  });

  // viewer untuk tes role: andi (owner HIMA) gabung fesbud lalu dijadikan viewer oleh danu
  await api('EXTRA', andi, 'POST', '/orgs/join', { code: 'FESBUD-7Q2K' });
  const vr = await api('PATCH /o/{slug}/members/{userId}', danu, 'PATCH', `/o/fesbud-2026/members/${U.andi}`, { role: 'viewer' });
  const viewer = andi;
  await test('PATCH /o/{slug}/members/{userId}', 'owner menjadikan anggota viewer (Pembina)', async () => { status(vr, 200); eq(vr.body.role, 'viewer', 'role'); });

  // ================================================== BOARDS
  await test('GET /o/{slug}/boards', 'daftar board aktif + usage kuota', async () => {
    const r = await api('GET /o/{slug}/boards', sinta, 'GET', '/o/fesbud-2026/boards'); status(r, 200);
    eq(r.body.items.map((b: any) => b.id).sort(), [FB, FB2].sort(), 'board'); eq(r.body.usage, { used: 2, limit: 2 }, 'usage');
    const fb = r.body.items.find((b: any) => b.id === FB);
    eq(fb.taskCounts, { ide: 2, dikerjain: 2, review: 1, beres: 1, butuh_bantuan: 0 }, 'taskCounts');
  });
  await test('GET /o/{slug}/boards', '?archived=true kosong; viewer boleh membaca', async () => {
    const r = await api('GET /o/{slug}/boards', viewer, 'GET', '/o/fesbud-2026/boards?archived=true'); status(r, 200); eq(r.body.items, [], 'arsip');
  });
  await test('POST /o/{slug}/boards', 'member -> 403 FORBIDDEN_ROLE; viewer juga', async () => {
    status(await api('POST /o/{slug}/boards', sinta, 'POST', '/o/fesbud-2026/boards', { name: 'X' }), 403, 'FORBIDDEN_ROLE');
    status(await api('POST /o/{slug}/boards', viewer, 'POST', '/o/fesbud-2026/boards', { name: 'X' }), 403, 'FORBIDDEN_ROLE');
  });
  await test('POST /o/{slug}/boards', 'kuota free penuh -> 403 QUOTA_BOARDS + tercatat quota.blocked', async () => {
    const r = await api('POST /o/{slug}/boards', danu, 'POST', '/o/fesbud-2026/boards', { name: 'Dokumentasi' });
    status(r, 403, 'QUOTA_BOARDS'); eq([r.body.error.details.used, r.body.error.details.limit], [2, 2], 'details');
    const l = await sql(`SELECT count(*)::int n FROM activity_log WHERE org_id = $1 AND action = 'quota.blocked'`, [ORG.fesbud]);
    eq(l[0].n, 1, 'quota.blocked');
  });
  let himaNewBoard = '';
  await test('POST /o/{slug}/boards', 'admin HIMA (pro) membuat board -> 201', async () => {
    const r = await api('POST /o/{slug}/boards', rara, 'POST', '/o/hima-if/boards', { name: 'Dies Natalis', eventName: 'Dies', eventDate: addDays(today, 2) });
    status(r, 201); eq([r.body.daysLeft, r.body.panicMode], [2, true], 'daysLeft/panic (pro)'); himaNewBoard = r.body.id;
  });
  await test('POST /o/{slug}/boards', 'nama kosong / tanggal salah -> 400', async () => {
    const r = await api('POST /o/{slug}/boards', rara, 'POST', '/o/hima-if/boards', { name: '', eventDate: '22-12-2026' });
    status(r, 400, 'VALIDATION_FAILED'); expect(r.body.error.details.fields.name && r.body.error.details.fields.eventDate, 'fields');
  });
  await test('POST /o/{slug}/boards', 'balapan: 3 request bersamaan di slot terakhir -> hanya 1 berhasil', async () => {
    const o = await api('EXTRA', newbie, 'POST', '/orgs', { name: 'Balapan Board', slug: 'balapan-board' });
    status(await api('POST /o/{slug}/boards', newbie, 'POST', '/o/balapan-board/boards', { name: 'Satu' }), 201);
    const rs = await Promise.all([1, 2, 3].map((i) => api('POST /o/{slug}/boards', newbie, 'POST', '/o/balapan-board/boards', { name: `Lomba ${i}` })));
    eq(rs.map((r) => r.status).sort(), [201, 403, 403], 'status');
    const n = await sql(`SELECT count(*)::int n FROM boards WHERE org_id = $1`, [o.body.org.id]);
    eq(n[0].n, 2, 'jumlah board');
  });

  await test('GET /o/{slug}/boards/{boardId}', 'papan kanban: kolom, urutan, anggota tenant ini saja', async () => {
    const r = await api('GET /o/{slug}/boards/{boardId}', sinta, 'GET', `/o/fesbud-2026/boards/${FB}`); status(r, 200);
    eq(r.body.columns.map((c: any) => c.key), ['ide', 'dikerjain', 'review', 'beres'], 'kolom (butuh_bantuan disembunyikan saat kosong)');
    for (const c of r.body.columns) eq(c.tasks.map((x: any) => x.position), c.tasks.map((_: any, i: number) => i), `urutan ${c.key}`);
    const ids = r.body.members.map((m: any) => m.id);
    const real = (await sql(`SELECT user_id FROM memberships WHERE org_id = $1`, [ORG.fesbud])).map((x) => x.user_id);
    eq([...ids].sort(), real.sort(), 'anggota (tanpa dobel, tanpa tenant lain)');
    const venue = r.body.columns[1].tasks.find((x: any) => x.id === T(3));
    const due = (await sql(`SELECT due_date::text d FROM tasks WHERE id = $1`, [T(3)]))[0].d; // seed: CURRENT_DATE + 1
    const dd = daysBetween(today, due);
    eq([venue.hot, venue.late], [dd <= 1, dd < 0], 'hot/late venue');
  });
  await test('GET /o/{slug}/boards/{boardId}', 'board HIMA dibuka lewat fesbud -> 404 + access.denied', async () => {
    status(await api('GET /o/{slug}/boards/{boardId}', rara, 'GET', `/o/fesbud-2026/boards/${HB}`), 404, 'NOT_FOUND');
    const l = await sql(`SELECT actor_id, target_id FROM activity_log WHERE org_id = $1 AND action = 'access.denied' ORDER BY id DESC LIMIT 1`, [ORG.fesbud]);
    eq([l[0]?.actor_id, l[0]?.target_id], [U.rara, HB], 'audit');
  });
  await test('GET /o/{slug}/boards/{boardId}', 'id tidak ada / bukan UUID -> 404 (bukan 500)', async () => {
    status(await api('GET /o/{slug}/boards/{boardId}', rara, 'GET', `/o/fesbud-2026/boards/${NO_SUCH}`), 404, 'NOT_FOUND');
    status(await api('GET /o/{slug}/boards/{boardId}', rara, 'GET', '/o/fesbud-2026/boards/bukan-uuid'), 404, 'NOT_FOUND');
  });

  await test('PATCH /o/{slug}/boards/{boardId}', 'arsip -> kuota kembali, buat board baru, buka arsip -> QUOTA_BOARDS', async () => {
    const a = await api('PATCH /o/{slug}/boards/{boardId}', danu, 'PATCH', `/o/fesbud-2026/boards/${FB2}`, { archived: true });
    status(a, 200); expect(a.body.archivedAt, 'archivedAt kosong');
    status(await api('POST /o/{slug}/boards', danu, 'POST', '/o/fesbud-2026/boards', { name: 'Dokumentasi' }), 201);
    status(await api('PATCH /o/{slug}/boards/{boardId}', danu, 'PATCH', `/o/fesbud-2026/boards/${FB2}`, { archived: false }), 403, 'QUOTA_BOARDS');
    const l = await api('GET /o/{slug}/boards', danu, 'GET', '/o/fesbud-2026/boards?archived=true');
    eq(l.body.items.map((b: any) => b.id), [FB2], 'daftar arsip');
  });
  await test('PATCH /o/{slug}/boards/{boardId}', 'paket free tidak punya Mode Panik walau H-2', async () => {
    const r = await api('PATCH /o/{slug}/boards/{boardId}', danu, 'PATCH', `/o/fesbud-2026/boards/${FB}`, { eventDate: addDays(today, 2) });
    status(r, 200); eq([r.body.daysLeft, r.body.panicMode], [2, false], 'daysLeft/panic');
    await api('EXTRA', danu, 'PATCH', `/o/fesbud-2026/boards/${FB}`, { eventDate: '2026-12-22', name: 'Acara Utama' });
  });
  await test('PATCH /o/{slug}/boards/{boardId}', 'member -> 403; board tenant lain -> 404; tanggal salah -> 400', async () => {
    status(await api('PATCH /o/{slug}/boards/{boardId}', sinta, 'PATCH', `/o/fesbud-2026/boards/${FB}`, { name: 'x' }), 403, 'FORBIDDEN_ROLE');
    status(await api('PATCH /o/{slug}/boards/{boardId}', danu, 'PATCH', `/o/fesbud-2026/boards/${HB}`, { name: 'hack' }), 404, 'NOT_FOUND');
    status(await api('PATCH /o/{slug}/boards/{boardId}', danu, 'PATCH', `/o/fesbud-2026/boards/${FB}`, { eventDate: 'besok' }), 400, 'VALIDATION_FAILED');
    const n = await sql(`SELECT name FROM boards WHERE id = $1`, [HB]); eq(n[0].name, 'Proker Desember', 'board HIMA berubah');
  });

  // ================================================== TASKS
  let newTask = '';
  await test('POST /o/{slug}/boards/{boardId}/tasks', 'member membuat tugas -> 201, di urutan paling bawah', async () => {
    const r = await api('POST /o/{slug}/boards/{boardId}/tasks', sinta, 'POST', `/o/fesbud-2026/boards/${FB}/tasks`,
      { title: 'Cetak banner', size: 'S', assigneeId: U.sinta, dueDate: addDays(today, 5), col: 'dikerjain' });
    status(r, 201); eq([r.body.col, r.body.position, r.body.assignee.id], ['dikerjain', 2, U.sinta], 'col/pos/assignee'); newTask = r.body.id;
  });
  await test('POST /o/{slug}/boards/{boardId}/tasks', 'col default ide', async () => {
    const r = await api('POST /o/{slug}/boards/{boardId}/tasks', bima, 'POST', `/o/fesbud-2026/boards/${FB}/tasks`, { title: 'Ide doorprize', size: 'M' });
    status(r, 201); eq([r.body.col, r.body.position, r.body.assignee], ['ide', 2, null], 'col/pos/assignee');
  });
  await test('POST /o/{slug}/boards/{boardId}/tasks', 'pemilik dari tenant lain -> 400 (FK komposit)', async () => {
    status(await api('POST /o/{slug}/boards/{boardId}/tasks', sinta, 'POST', `/o/fesbud-2026/boards/${FB}/tasks`, { title: 'x', size: 'S', assigneeId: NO_SUCH }), 400, 'VALIDATION_FAILED');
    const r = await api('POST /o/{slug}/boards/{boardId}/tasks', rara, 'POST', `/o/hima-if/boards/${HB}/tasks`, { title: 'x', size: 'S', assigneeId: U.sinta });
    status(r, 400, 'VALIDATION_FAILED');
  });
  await test('POST /o/{slug}/boards/{boardId}/tasks', 'ukuran/judul/tanggal salah -> 400', async () => {
    const r = await api('POST /o/{slug}/boards/{boardId}/tasks', sinta, 'POST', `/o/fesbud-2026/boards/${FB}/tasks`, { title: '', size: 'XL', dueDate: '20/12' });
    status(r, 400, 'VALIDATION_FAILED');
    for (const f of ['title', 'size', 'dueDate']) expect(r.body.error.details.fields[f], `field ${f}`);
  });
  await test('POST /o/{slug}/boards/{boardId}/tasks', 'board tenant lain -> 404; viewer -> 403', async () => {
    status(await api('POST /o/{slug}/boards/{boardId}/tasks', sinta, 'POST', `/o/fesbud-2026/boards/${HB}/tasks`, { title: 'x', size: 'S' }), 404, 'NOT_FOUND');
    status(await api('POST /o/{slug}/boards/{boardId}/tasks', viewer, 'POST', `/o/fesbud-2026/boards/${FB}/tasks`, { title: 'x', size: 'S' }), 403, 'FORBIDDEN_ROLE');
  });

  await test('GET /o/{slug}/tasks/{taskId}', 'detail + history + nudgesToday', async () => {
    const r = await api('GET /o/{slug}/tasks/{taskId}', sinta, 'GET', `/o/fesbud-2026/tasks/${newTask}`); status(r, 200);
    eq(r.body.history[0]?.action, 'task.created', 'history'); eq(r.body.nudgesToday, 0, 'nudgesToday');
  });
  await test('GET /o/{slug}/tasks/{taskId}', 'task HIMA lewat fesbud -> 404 + access.denied', async () => {
    status(await api('GET /o/{slug}/tasks/{taskId}', sinta, 'GET', `/o/fesbud-2026/tasks/${H(2)}`), 404, 'NOT_FOUND');
    const l = await sql(`SELECT target_id FROM activity_log WHERE org_id = $1 AND action = 'access.denied' ORDER BY id DESC LIMIT 1`, [ORG.fesbud]);
    eq(l[0].target_id, H(2), 'audit');
  });

  await test('PATCH /o/{slug}/tasks/{taskId}', 'ubah judul, kosongkan deadline, field lain tetap', async () => {
    const r = await api('PATCH /o/{slug}/tasks/{taskId}', sinta, 'PATCH', `/o/fesbud-2026/tasks/${T(4)}`, { title: 'Desain poster v2', dueDate: null });
    status(r, 200); eq([r.body.title, r.body.dueDate, r.body.size, r.body.assignee.id], ['Desain poster v2', null, 'M', U.sinta], 'task');
  });
  await test('PATCH /o/{slug}/tasks/{taskId}', 'assignee null / tenant lain / ukuran salah', async () => {
    const a = await api('PATCH /o/{slug}/tasks/{taskId}', sinta, 'PATCH', `/o/fesbud-2026/tasks/${T(1)}`, { assigneeId: null });
    status(a, 200); eq(a.body.assignee, null, 'assignee');
    await api('EXTRA', danu, 'PATCH', `/o/fesbud-2026/tasks/${T(1)}`, { assigneeId: U.danu });
    status(await api('PATCH /o/{slug}/tasks/{taskId}', rara, 'PATCH', `/o/hima-if/tasks/${H(1)}`, { assigneeId: U.sinta }), 400, 'VALIDATION_FAILED');
    status(await api('PATCH /o/{slug}/tasks/{taskId}', sinta, 'PATCH', `/o/fesbud-2026/tasks/${T(1)}`, { size: 'XXL' }), 400, 'VALIDATION_FAILED');
  });
  await test('PATCH /o/{slug}/tasks/{taskId}', 'task tenant lain -> 404 dan datanya tidak berubah; viewer -> 403', async () => {
    status(await api('PATCH /o/{slug}/tasks/{taskId}', rara, 'PATCH', `/o/fesbud-2026/tasks/${H(2)}`, { title: 'hack' }), 404, 'NOT_FOUND');
    const n = await sql(`SELECT title FROM tasks WHERE id = $1`, [H(2)]); eq(n[0].title, 'Form pendaftaran peserta', 'judul HIMA');
    status(await api('PATCH /o/{slug}/tasks/{taskId}', viewer, 'PATCH', `/o/fesbud-2026/tasks/${T(1)}`, { title: 'x' }), 403, 'FORBIDDEN_ROLE');
  });

  await test('DELETE /o/{slug}/tasks/{taskId}', 'member bukan pembuat -> 403', async () => {
    status(await api('DELETE /o/{slug}/tasks/{taskId}', bima, 'DELETE', `/o/fesbud-2026/tasks/${T(1)}`), 403, 'FORBIDDEN_ROLE');
  });
  await test('DELETE /o/{slug}/tasks/{taskId}', 'pembuat menghapus -> 204, urutan kolom rapat lagi', async () => {
    const tmp = await api('EXTRA', bima, 'POST', `/o/fesbud-2026/boards/${FB}/tasks`, { title: 'Hapus aku', size: 'S', col: 'dikerjain' });
    await api('EXTRA', bima, 'POST', `/o/fesbud-2026/tasks/${tmp.body.id}/move`, { col: 'dikerjain', position: 0 });
    const r = await api('DELETE /o/{slug}/tasks/{taskId}', bima, 'DELETE', `/o/fesbud-2026/tasks/${tmp.body.id}`);
    status(r, 204); await columnsContiguous(FB);
  });
  await test('DELETE /o/{slug}/tasks/{taskId}', 'tenant lain -> 404 (task HIMA tetap ada); viewer -> 403', async () => {
    status(await api('DELETE /o/{slug}/tasks/{taskId}', danu, 'DELETE', `/o/fesbud-2026/tasks/${H(4)}`), 404, 'NOT_FOUND');
    eq((await sql(`SELECT count(*)::int n FROM tasks WHERE id = $1`, [H(4)]))[0].n, 1, 'task HIMA');
    status(await api('DELETE /o/{slug}/tasks/{taskId}', viewer, 'DELETE', `/o/fesbud-2026/tasks/${T(1)}`), 403, 'FORBIDDEN_ROLE');
  });

  // ---- move + XP
  await test('POST /o/{slug}/tasks/{taskId}/move', 'ke review: tanpa XP (xp null)', async () => {
    const r = await api('POST /o/{slug}/tasks/{taskId}/move', sinta, 'POST', `/o/fesbud-2026/tasks/${newTask}/move`, { col: 'review', position: 0 });
    status(r, 200); eq([r.body.task.col, r.body.task.position, r.body.xp], ['review', 0, null], 'move');
  });
  await test('POST /o/{slug}/tasks/{taskId}/move', 'review -> beres oleh orang lain: pemilik 10+2, reviewer +5', async () => {
    const r = await api('POST /o/{slug}/tasks/{taskId}/move', rara, 'POST', `/o/fesbud-2026/tasks/${newTask}/move`, { col: 'beres', position: 0 });
    status(r, 200); expect(r.body.task.doneAt, 'doneAt kosong');
    eq(r.body.xp.awards, [{ userId: U.sinta, points: 10, reason: 'task_done' }, { userId: U.sinta, points: 2, reason: 'early_bonus' },
      { userId: U.rara, points: 5, reason: 'review' }], 'awards');
  });
  await test('POST /o/{slug}/tasks/{taskId}/move', 'keluar lalu masuk beres lagi: tidak ada XP baru', async () => {
    await api('EXTRA', rara, 'POST', `/o/fesbud-2026/tasks/${newTask}/move`, { col: 'dikerjain', position: 0 });
    const r = await api('POST /o/{slug}/tasks/{taskId}/move', rara, 'POST', `/o/fesbud-2026/tasks/${newTask}/move`, { col: 'beres', position: 0 });
    status(r, 200); eq(r.body.xp, null, 'xp');
  });
  await test('POST /o/{slug}/tasks/{taskId}/move', 'telat: L 50 lalu -25', async () => {
    const r = await api('POST /o/{slug}/tasks/{taskId}/move', bima, 'POST', `/o/fesbud-2026/tasks/${T(5)}/move`, { col: 'beres', position: 0 });
    status(r, 200); eq(r.body.xp.awards, [{ userId: U.bima, points: 50, reason: 'task_done' }, { userId: U.bima, points: -25, reason: 'late_penalty' }], 'awards');
  });
  await test('POST /o/{slug}/tasks/{taskId}/move', 'kartu tanpa pemilik jadi milik yang memindahkan; tanpa deadline = tanpa bonus', async () => {
    const c = await api('EXTRA', bima, 'POST', `/o/fesbud-2026/boards/${FB}/tasks`, { title: 'Tanpa pemilik', size: 'S' });
    const r = await api('POST /o/{slug}/tasks/{taskId}/move', bima, 'POST', `/o/fesbud-2026/tasks/${c.body.id}/move`, { col: 'beres', position: 0 });
    status(r, 200); eq(r.body.task.assignee.id, U.bima, 'assignee'); eq(r.body.xp.awards, [{ userId: U.bima, points: 10, reason: 'task_done' }], 'awards');
  });
  await test('POST /o/{slug}/tasks/{taskId}/move', 'posisi kebesaran dijepit ke paling bawah; urutan tetap rapat', async () => {
    const r = await api('POST /o/{slug}/tasks/{taskId}/move', sinta, 'POST', `/o/fesbud-2026/tasks/${T(2)}/move`, { col: 'dikerjain', position: 99 });
    status(r, 200); const n = await sql(`SELECT count(*)::int n FROM tasks WHERE board_id = $1 AND col = 'dikerjain'`, [FB]);
    eq(r.body.task.position, n[0].n - 1, 'posisi');
    await api('EXTRA', sinta, 'POST', `/o/fesbud-2026/tasks/${T(2)}/move`, { col: 'dikerjain', position: 0 }); // geser dalam kolom yang sama
    await columnsContiguous(FB);
  });
  await test('POST /o/{slug}/tasks/{taskId}/move', 'kolom/posisi salah -> 400; viewer -> 403; tenant lain -> 404', async () => {
    status(await api('POST /o/{slug}/tasks/{taskId}/move', sinta, 'POST', `/o/fesbud-2026/tasks/${T(2)}/move`, { col: 'selesai', position: -1 }), 400, 'VALIDATION_FAILED');
    status(await api('POST /o/{slug}/tasks/{taskId}/move', viewer, 'POST', `/o/fesbud-2026/tasks/${T(2)}/move`, { col: 'ide', position: 0 }), 403, 'FORBIDDEN_ROLE');
    status(await api('POST /o/{slug}/tasks/{taskId}/move', rara, 'POST', `/o/fesbud-2026/tasks/${H(1)}/move`, { col: 'beres', position: 0 }), 404, 'NOT_FOUND');
    eq((await sql(`SELECT col FROM tasks WHERE id = $1`, [H(1)]))[0].col, 'dikerjain', 'task HIMA tidak pindah');
  });
  await test('POST /o/{slug}/tasks/{taskId}/move', 'paket free: tidak ada badge walau syarat terpenuhi', async () => {
    eq((await sql(`SELECT count(*)::int n FROM user_badges WHERE org_id = $1`, [ORG.fesbud]))[0].n, 0, 'badge fesbud');
  });
  await test('POST /o/{slug}/tasks/{taskId}/move', 'badge HIMA (pro): kalong, tukang_review, anti_molor, gercep', async () => {
    // kalong: satu tugas beres jam 01.30 WIB, badge dicek saat XP berikutnya
    const k1 = await api('EXTRA', maya, 'POST', `/o/hima-if/boards/${HB2}/tasks`, { title: 'Begadang 1', size: 'S', assigneeId: U.maya });
    await api('EXTRA', maya, 'POST', `/o/hima-if/tasks/${k1.body.id}/move`, { col: 'beres', position: 0 });
    await sql(`UPDATE tasks SET done_at = ($2::date + time '01:30') AT TIME ZONE 'Asia/Jakarta' WHERE id = $1`, [k1.body.id, today]);
    let reviewBadge = false; const mayaBadges = new Set<string>();
    for (let i = 1; i <= 10; i++) {
      const c = await api('EXTRA', maya, 'POST', `/o/hima-if/boards/${HB2}/tasks`, { title: `Review ${i}`, size: 'S', assigneeId: U.maya, dueDate: addDays(today, 3), col: 'review' });
      const r = await api('POST /o/{slug}/tasks/{taskId}/move', andi, 'POST', `/o/hima-if/tasks/${c.body.id}/move`, { col: 'beres', position: 0 });
      status(r, 200);
      if (r.body.xp.me.newBadges.includes('tukang_review')) { reviewBadge = true; eq(i, 10, 'tukang_review di review ke-'); }
    }
    for (const b of await sql(`SELECT badge FROM user_badges WHERE org_id = $1 AND user_id = $2`, [ORG.hima, U.maya])) mayaBadges.add(b.badge);
    expect(reviewBadge, 'andi tidak dapat tukang_review');
    for (const b of ['kalong', 'anti_molor', 'gercep']) expect(mayaBadges.has(b), `maya tidak dapat ${b}`);
  });

  // ---- throw / catch
  await test('POST /o/{slug}/tasks/{taskId}/throw', 'lempar -> kolom butuh_bantuan paling bawah, pemilik tetap, tanpa notifikasi', async () => {
    const before = (await sql(`SELECT count(*)::int n FROM nudges`))[0].n;
    const r = await api('POST /o/{slug}/tasks/{taskId}/throw', bima, 'POST', `/o/fesbud-2026/tasks/${T(3)}/throw`, { note: 'Ada yang bisa bantu?' });
    status(r, 200); eq([r.body.col, r.body.position, r.body.assignee.id], ['butuh_bantuan', 0, U.bima], 'task');
    eq((await sql(`SELECT count(*)::int n FROM nudges`))[0].n, before, 'notifikasi');
    const b = await api('EXTRA', sinta, 'GET', `/o/fesbud-2026/boards/${FB}`);
    expect(b.body.columns.some((c: any) => c.key === 'butuh_bantuan' && c.tasks.length === 1), 'kolom Butuh Bantuan tidak muncul');
    const l = await sql(`SELECT meta FROM activity_log WHERE action = 'task.thrown' AND target_id = $1`, [T(3)]);
    eq(l[0]?.meta?.note, 'Ada yang bisa bantu?', 'log task.thrown');
    await columnsContiguous(FB);
  });
  await test('POST /o/{slug}/tasks/{taskId}/throw', 'sudah dilempar / sudah beres -> 400; viewer -> 403; tenant lain -> 404', async () => {
    status(await api('POST /o/{slug}/tasks/{taskId}/throw', bima, 'POST', `/o/fesbud-2026/tasks/${T(3)}/throw`), 400, 'VALIDATION_FAILED');
    status(await api('POST /o/{slug}/tasks/{taskId}/throw', sinta, 'POST', `/o/fesbud-2026/tasks/${T(7)}/throw`), 400, 'VALIDATION_FAILED');
    status(await api('POST /o/{slug}/tasks/{taskId}/throw', viewer, 'POST', `/o/fesbud-2026/tasks/${T(4)}/throw`), 403, 'FORBIDDEN_ROLE');
    status(await api('POST /o/{slug}/tasks/{taskId}/throw', rara, 'POST', `/o/fesbud-2026/tasks/${H(1)}/throw`), 404, 'NOT_FOUND');
  });
  await test('POST /o/{slug}/tasks/{taskId}/throw', 'catatan lebih dari 200 karakter -> 400', async () => {
    status(await api('POST /o/{slug}/tasks/{taskId}/throw', sinta, 'POST', `/o/fesbud-2026/tasks/${T(4)}/throw`, { note: 'x'.repeat(201) }), 400, 'VALIDATION_FAILED');
  });
  await test('POST /o/{slug}/tasks/{taskId}/catch', 'pemilik menangkap kartunya sendiri -> 400', async () => {
    status(await api('POST /o/{slug}/tasks/{taskId}/catch', bima, 'POST', `/o/fesbud-2026/tasks/${T(3)}/catch`), 400, 'VALIDATION_FAILED');
  });
  await test('POST /o/{slug}/tasks/{taskId}/catch', 'balapan: danu & sinta menangkap bersamaan -> hanya 1 dapat XP', async () => {
    const rs = await Promise.all([danu, sinta].map((tok) => api('POST /o/{slug}/tasks/{taskId}/catch', tok, 'POST', `/o/fesbud-2026/tasks/${T(3)}/catch`)));
    eq(rs.map((r) => r.status).sort(), [200, 400], 'status');
    const win = rs.find((r) => r.status === 200)!;
    eq([win.body.task.col, win.body.task.position], ['dikerjain', 0], 'kolom');
    eq(win.body.xp.awards.length, 1, 'awards'); eq(win.body.xp.awards[0].points, 10, 'rescue');
    eq((await sql(`SELECT count(*)::int n FROM xp_ledger WHERE task_id = $1 AND reason = 'rescue'`, [T(3)]))[0].n, 1, 'baris rescue');
    eq(win.body.task.assignee.id, win.body.xp.awards[0].userId, 'pemilik baru = penangkap');
    await columnsContiguous(FB);
  });
  await test('POST /o/{slug}/tasks/{taskId}/catch', 'paket pro: penangkap dapat badge penyelamat', async () => {
    const r = await api('POST /o/{slug}/tasks/{taskId}/catch', maya, 'POST', `/o/hima-if/tasks/${H(5)}/catch`);
    status(r, 200); expect(r.body.xp.me.newBadges.includes('penyelamat'), `newBadges ${JSON.stringify(r.body.xp.me.newBadges)}`);
  });
  await test('POST /o/{slug}/tasks/{taskId}/catch', 'bukan di butuh_bantuan -> 400; viewer -> 403; tenant lain -> 404', async () => {
    status(await api('POST /o/{slug}/tasks/{taskId}/catch', sinta, 'POST', `/o/fesbud-2026/tasks/${T(6)}/catch`), 400, 'VALIDATION_FAILED');
    status(await api('POST /o/{slug}/tasks/{taskId}/catch', viewer, 'POST', `/o/fesbud-2026/tasks/${T(6)}/catch`), 403, 'FORBIDDEN_ROLE');
    status(await api('POST /o/{slug}/tasks/{taskId}/catch', sinta, 'POST', `/o/fesbud-2026/tasks/${H(5)}/catch`), 404, 'NOT_FOUND');
  });

  // ---- nudge / notifications
  await test('POST /o/{slug}/tasks/{taskId}/nudge', 'colek tanpa pesan -> pesan acak, remainingToday 2', async () => {
    const r = await api('POST /o/{slug}/tasks/{taskId}/nudge', rara, 'POST', `/o/fesbud-2026/tasks/${T(4)}/nudge`, {});
    status(r, 201); expect(r.body.message.length > 0, 'pesan kosong'); eq([r.body.to.id, r.body.remainingToday], [U.sinta, 2], 'to/remaining');
  });
  await test('POST /o/{slug}/tasks/{taskId}/nudge', 'balapan: 4 colek bersamaan -> tepat 2 berhasil (batas 3/hari)', async () => {
    const rs = await Promise.all([bima, danu, maya, rara].map((tok) => api('POST /o/{slug}/tasks/{taskId}/nudge', tok, 'POST', `/o/fesbud-2026/tasks/${T(4)}/nudge`, { message: 'Ayo!' })));
    eq(rs.map((r) => r.status).sort(), [201, 201, 429, 429], 'status');
    eq(rs.find((r) => r.status === 429)!.body.error.details, { limit: 3 }, 'details');
    const d = await api('EXTRA', sinta, 'GET', `/o/fesbud-2026/tasks/${T(4)}`); eq(d.body.nudgesToday, 3, 'nudgesToday');
  });
  await test('POST /o/{slug}/tasks/{taskId}/nudge', 'diri sendiri / tanpa pemilik / sudah beres -> 400', async () => {
    status(await api('POST /o/{slug}/tasks/{taskId}/nudge', rara, 'POST', `/o/fesbud-2026/tasks/${T(6)}/nudge`), 400, 'VALIDATION_FAILED');
    status(await api('POST /o/{slug}/tasks/{taskId}/nudge', andi, 'POST', `/o/hima-if/tasks/${H(4)}/nudge`), 400, 'VALIDATION_FAILED');
    status(await api('POST /o/{slug}/tasks/{taskId}/nudge', rara, 'POST', `/o/fesbud-2026/tasks/${T(7)}/nudge`), 400, 'VALIDATION_FAILED');
  });
  await test('POST /o/{slug}/tasks/{taskId}/nudge', 'pesan > 200 karakter -> 400; viewer -> 403; tenant lain -> 404', async () => {
    status(await api('POST /o/{slug}/tasks/{taskId}/nudge', rara, 'POST', `/o/fesbud-2026/tasks/${T(6)}/nudge`, { message: 'x'.repeat(201) }), 400, 'VALIDATION_FAILED');
    status(await api('POST /o/{slug}/tasks/{taskId}/nudge', viewer, 'POST', `/o/fesbud-2026/tasks/${T(1)}/nudge`), 403, 'FORBIDDEN_ROLE');
    status(await api('POST /o/{slug}/tasks/{taskId}/nudge', sinta, 'POST', `/o/fesbud-2026/tasks/${H(1)}/nudge`), 404, 'NOT_FOUND');
  });

  let notifIds: number[] = [];
  await test('GET /o/{slug}/notifications', 'colek untuk saya saja, terbaru dulu, unreadCount', async () => {
    const r = await api('GET /o/{slug}/notifications', sinta, 'GET', '/o/fesbud-2026/notifications'); status(r, 200);
    const mine = (await sql(`SELECT count(*)::int n FROM nudges WHERE org_id = $1 AND to_user = $2 AND read_at IS NULL`, [ORG.fesbud, U.sinta]))[0].n;
    eq(r.body.unreadCount, mine, 'unreadCount');
    const ids = r.body.items.map((x: any) => x.id); eq(ids, [...ids].sort((a: number, b: number) => b - a), 'urutan');
    expect(r.body.items.every((x: any) => x.type === 'nudge' && x.task.id), 'bentuk item'); notifIds = ids;
  });
  await test('GET /o/{slug}/notifications', 'colek di tenant lain tidak ikut (rara: fesbud vs HIMA)', async () => {
    await api('EXTRA', andi, 'POST', `/o/hima-if/tasks/${H(2)}/nudge`, { message: 'dari HIMA' });
    const f = await api('GET /o/{slug}/notifications', rara, 'GET', '/o/fesbud-2026/notifications');
    expect(!f.body.items.some((x: any) => x.message === 'dari HIMA'), 'colek HIMA bocor ke fesbud');
    const h = await api('GET /o/{slug}/notifications', rara, 'GET', '/o/hima-if/notifications');
    expect(h.body.items.some((x: any) => x.message === 'dari HIMA'), 'colek HIMA hilang');
  });
  await test('POST /o/{slug}/notifications/read', 'tandai satu -> unread berkurang 1; ?unread=true menyaring', async () => {
    status(await api('POST /o/{slug}/notifications/read', sinta, 'POST', '/o/fesbud-2026/notifications/read', { ids: [notifIds[0]] }), 204);
    const r = await api('GET /o/{slug}/notifications', sinta, 'GET', '/o/fesbud-2026/notifications?unread=true');
    eq(r.body.items.length, notifIds.length - 1, 'item belum dibaca'); expect(r.body.items.every((x: any) => x.readAt === null), 'readAt');
  });
  await test('POST /o/{slug}/notifications/read', 'orang lain tidak bisa menandai colek milik sinta', async () => {
    status(await api('POST /o/{slug}/notifications/read', rara, 'POST', '/o/fesbud-2026/notifications/read', { ids: notifIds }), 204);
    status(await api('POST /o/{slug}/notifications/read', rara, 'POST', '/o/fesbud-2026/notifications/read', { all: true }), 204);
    const r = await api('GET /o/{slug}/notifications', sinta, 'GET', '/o/fesbud-2026/notifications?unread=true');
    eq(r.body.items.length, notifIds.length - 1, 'masih belum dibaca');
  });
  await test('POST /o/{slug}/notifications/read', 'all:true -> 0 belum dibaca; body kosong -> 400', async () => {
    status(await api('POST /o/{slug}/notifications/read', sinta, 'POST', '/o/fesbud-2026/notifications/read', { all: true }), 204);
    eq((await api('EXTRA', sinta, 'GET', '/o/fesbud-2026')).body.unreadNotifications, 0, 'unread beranda');
    status(await api('POST /o/{slug}/notifications/read', sinta, 'POST', '/o/fesbud-2026/notifications/read', {}), 400, 'VALIDATION_FAILED');
  });

  // ================================================== LEADERBOARD & MEMBERS
  await sql(`INSERT INTO xp_ledger (org_id, user_id, points, reason, created_at) VALUES ($1, $2, 500, 'task_done', now() - interval '20 days')`, [ORG.fesbud, U.danu]);
  await test('GET /o/{slug}/leaderboard', 'week tidak menghitung XP lama; all menghitung', async () => {
    const w = await api('GET /o/{slug}/leaderboard', sinta, 'GET', '/o/fesbud-2026/leaderboard?period=week');
    const a = await api('GET /o/{slug}/leaderboard', sinta, 'GET', '/o/fesbud-2026/leaderboard?period=all');
    status(w, 200); status(a, 200);
    const xpOf = (r: Res) => r.body.entries.find((e: any) => e.user.id === U.danu).xp;
    eq(xpOf(a) - xpOf(w), 500, 'selisih XP lama');
    eq(a.body.entries[0].user.id, U.danu, 'peringkat 1 all');
    const xs = w.body.entries.map((e: any) => e.xp); eq(xs, [...xs].sort((p: number, q: number) => q - p), 'urutan');
    eq(w.body.entries.map((e: any) => e.rank), w.body.entries.map((_: any, i: number) => i + 1), 'rank');
  });
  await test('GET /o/{slug}/leaderboard', 'XP sama dengan isi xp_ledger tenant ini (tidak dobel)', async () => {
    const a = await api('GET /o/{slug}/leaderboard', rara, 'GET', '/o/fesbud-2026/leaderboard?period=all');
    const real = await sql(`SELECT user_id, sum(points)::int s FROM xp_ledger WHERE org_id = $1 GROUP BY user_id`, [ORG.fesbud]);
    for (const r of real) eq(a.body.entries.find((e: any) => e.user.id === r.user_id)?.xp, r.s, `XP ${r.user_id}`);
  });
  await test('GET /o/{slug}/leaderboard', 'period salah -> 400; viewer boleh; tenant lain -> 404', async () => {
    status(await api('GET /o/{slug}/leaderboard', rara, 'GET', '/o/fesbud-2026/leaderboard?period=year'), 400, 'VALIDATION_FAILED');
    status(await api('GET /o/{slug}/leaderboard', viewer, 'GET', '/o/fesbud-2026/leaderboard'), 200);
    status(await api('GET /o/{slug}/leaderboard', sinta, 'GET', '/o/hima-if/leaderboard'), 404, 'NOT_FOUND');
  });

  await test('GET /o/{slug}/members', 'email hanya untuk owner/admin', async () => {
    const m = await api('GET /o/{slug}/members', sinta, 'GET', '/o/fesbud-2026/members');
    const o = await api('GET /o/{slug}/members', danu, 'GET', '/o/fesbud-2026/members');
    status(m, 200); status(o, 200);
    expect(m.body.items.every((x: any) => !('email' in x.user)), 'email bocor ke member');
    expect(o.body.items.every((x: any) => x.user.email), 'email tidak ada untuk owner');
    eq(m.body.items.length, 6, 'jumlah anggota fesbud (danu, sinta, rara, bima, maya, andi)');
  });
  await test('GET /o/{slug}/members/{userId}', 'profil: XP tenant ini, level, streak, badge, statistik', async () => {
    const r = await api('GET /o/{slug}/members/{userId}', rara, 'GET', `/o/hima-if/members/${U.maya}`); status(r, 200);
    const real = (await sql(`SELECT sum(points)::int s FROM xp_ledger WHERE org_id = $1 AND user_id = $2`, [ORG.hima, U.maya]))[0].s;
    eq(r.body.xp.total, real, 'xp total'); expect(r.body.streakDays >= 1, `streak ${r.body.streakDays}`);
    for (const b of ['kalong', 'gercep', 'penyelamat']) expect(r.body.badges.some((x: any) => x.code === b), `badge ${b}`);
    expect(r.body.level.name && 'nextMin' in r.body.level, 'level');
  });
  await test('GET /o/{slug}/members/{userId}', 'anggota tenant lain / id ngawur -> 404', async () => {
    status(await api('GET /o/{slug}/members/{userId}', sinta, 'GET', `/o/fesbud-2026/members/${NO_SUCH}`), 404, 'NOT_FOUND');
    status(await api('GET /o/{slug}/members/{userId}', rara, 'GET', `/o/hima-if/members/${U.sinta}`), 404, 'NOT_FOUND');
    status(await api('GET /o/{slug}/members/{userId}', rara, 'GET', '/o/hima-if/members/bukan-uuid'), 404, 'NOT_FOUND');
  });

  await test('PATCH /o/{slug}/members/{userId}', 'admin ubah role -> 403; admin ubah divisi -> 200', async () => {
    status(await api('PATCH /o/{slug}/members/{userId}', rara, 'PATCH', `/o/hima-if/members/${U.maya}`, { role: 'admin' }), 403, 'FORBIDDEN_ROLE');
    const r = await api('PATCH /o/{slug}/members/{userId}', rara, 'PATCH', `/o/hima-if/members/${U.maya}`, { division: 'Humas' });
    status(r, 200); eq([r.body.division, r.body.role], ['Humas', 'member'], 'divisi/role');
  });
  await test('PATCH /o/{slug}/members/{userId}', 'member -> 403; role tidak valid -> 400; anggota tenant lain -> 404', async () => {
    status(await api('PATCH /o/{slug}/members/{userId}', sinta, 'PATCH', `/o/fesbud-2026/members/${U.bima}`, { division: 'x' }), 403, 'FORBIDDEN_ROLE');
    status(await api('PATCH /o/{slug}/members/{userId}', danu, 'PATCH', `/o/fesbud-2026/members/${U.bima}`, { role: 'raja' }), 400, 'VALIDATION_FAILED');
    status(await api('PATCH /o/{slug}/members/{userId}', danu, 'PATCH', `/o/fesbud-2026/members/${NO_SUCH}`, { role: 'admin' }), 404, 'NOT_FOUND');
  });
  await test('PATCH /o/{slug}/members/{userId}', 'Ketua terakhir turun -> 409 LAST_OWNER; setelah ada Ketua kedua boleh', async () => {
    status(await api('PATCH /o/{slug}/members/{userId}', danu, 'PATCH', `/o/fesbud-2026/members/${U.danu}`, { role: 'member' }), 409, 'LAST_OWNER');
    status(await api('PATCH /o/{slug}/members/{userId}', danu, 'PATCH', `/o/fesbud-2026/members/${U.sinta}`, { role: 'owner' }), 200);
    status(await api('PATCH /o/{slug}/members/{userId}', danu, 'PATCH', `/o/fesbud-2026/members/${U.danu}`, { role: 'admin' }), 200);
    status(await api('PATCH /o/{slug}/members/{userId}', sinta, 'PATCH', `/o/fesbud-2026/members/${U.danu}`, { role: 'owner' }), 200);
    status(await api('PATCH /o/{slug}/members/{userId}', danu, 'PATCH', `/o/fesbud-2026/members/${U.sinta}`, { role: 'member' }), 200);
    const l = await sql(`SELECT count(*)::int n FROM activity_log WHERE org_id = $1 AND action = 'member.role_changed'`, [ORG.fesbud]);
    expect(l[0].n >= 5, 'member.role_changed tidak tercatat');
  });

  await test('DELETE /o/{slug}/members/{userId}', 'member mengeluarkan orang lain -> 403', async () => {
    status(await api('DELETE /o/{slug}/members/{userId}', bima, 'DELETE', `/o/fesbud-2026/members/${U.sinta}`), 403, 'FORBIDDEN_ROLE');
  });
  await test('DELETE /o/{slug}/members/{userId}', 'owner mengeluarkan bima: kartunya jadi tanpa pemilik, bima tidak bisa masuk lagi', async () => {
    status(await api('DELETE /o/{slug}/members/{userId}', danu, 'DELETE', `/o/fesbud-2026/members/${U.bima}`), 204);
    eq((await sql(`SELECT count(*)::int n FROM tasks WHERE org_id = $1 AND assignee_id = $2`, [ORG.fesbud, U.bima]))[0].n, 0, 'kartu bima');
    status(await api('GET /o/{slug}', bima, 'GET', '/o/fesbud-2026'), 404, 'NOT_FOUND');
    status(await api('GET /o/{slug}/boards/{boardId}', bima, 'GET', `/o/fesbud-2026/boards/${FB}`), 404, 'NOT_FOUND');
  });
  await test('DELETE /o/{slug}/members/{userId}', 'keluar sendiri -> 204; Ketua terakhir keluar -> 409', async () => {
    status(await api('DELETE /o/{slug}/members/{userId}', maya, 'DELETE', `/o/fesbud-2026/members/${U.maya}`), 204);
    status(await api('DELETE /o/{slug}/members/{userId}', danu, 'DELETE', `/o/fesbud-2026/members/${U.danu}`), 409, 'LAST_OWNER');
    // maya tetap anggota HIMA
    status(await api('GET /o/{slug}', maya, 'GET', '/o/hima-if'), 200);
  });
  await test('DELETE /o/{slug}/members/{userId}', 'bukan anggota -> 404', async () => {
    status(await api('DELETE /o/{slug}/members/{userId}', danu, 'DELETE', `/o/fesbud-2026/members/${U.maya}`), 404, 'NOT_FOUND');
  });

  // ================================================== SETTINGS, PLAN, LOG
  await test('GET /o/{slug}/settings', 'kode undangan hanya untuk owner/admin; usage & fitur paket', async () => {
    const o = await api('GET /o/{slug}/settings', danu, 'GET', '/o/fesbud-2026/settings');
    const m = await api('GET /o/{slug}/settings', rara, 'GET', '/o/fesbud-2026/settings');
    status(o, 200); status(m, 200);
    eq(o.body.org.inviteCode, 'FESBUD-7Q2K', 'inviteCode'); expect(!('inviteCode' in m.body.org), 'kode bocor ke member');
    eq([o.body.plan.name, o.body.plan.logDays, o.body.usage.boards.limit], ['free', 7, 2], 'paket');
  });
  await test('PATCH /o/{slug}/settings', 'ganti nama + rotasi kode: kode lama mati, kode baru jalan', async () => {
    const r = await api('PATCH /o/{slug}/settings', danu, 'PATCH', '/o/fesbud-2026/settings', { name: 'Panitia Fesbud', rotateInviteCode: true });
    status(r, 200); expect(r.body.org.inviteCode !== 'FESBUD-7Q2K', 'kode tidak berubah'); eq(r.body.org.name, 'Panitia Fesbud', 'nama');
    status(await api('EXTRA', bima, 'POST', '/orgs/join', { code: 'FESBUD-7Q2K' }), 404, 'INVITE_NOT_FOUND');
    status(await api('EXTRA', bima, 'POST', '/orgs/join', { code: r.body.org.inviteCode }), 200);
  });
  await test('PATCH /o/{slug}/settings', 'admin/member -> 403; nama terlalu pendek -> 400', async () => {
    status(await api('PATCH /o/{slug}/settings', rara, 'PATCH', '/o/hima-if/settings', { name: 'Hack' }), 403, 'FORBIDDEN_ROLE');
    status(await api('PATCH /o/{slug}/settings', sinta, 'PATCH', '/o/fesbud-2026/settings', { rotateInviteCode: true }), 403, 'FORBIDDEN_ROLE');
    status(await api('PATCH /o/{slug}/settings', danu, 'PATCH', '/o/fesbud-2026/settings', { name: 'ab' }), 400, 'VALIDATION_FAILED');
  });

  await sql(`INSERT INTO activity_log (org_id, actor_id, action, created_at) VALUES ($1, $2, 'task.created', now() - interval '10 days')`, [ORG.fesbud, U.danu]);
  await test('GET /o/{slug}/log', 'paket free hanya 7 hari terakhir', async () => {
    const r = await api('GET /o/{slug}/log', danu, 'GET', '/o/fesbud-2026/log?limit=100'); status(r, 200);
    const cutoff = Date.now() - 7 * 86400e3 - 60e3;
    expect(r.body.items.every((x: any) => Date.parse(x.createdAt) >= cutoff), 'log lama ikut tampil');
  });
  await test('GET /o/{slug}/log', 'cursor: halaman 2 lanjut tanpa dobel; filter action', async () => {
    const p1 = await api('GET /o/{slug}/log', danu, 'GET', '/o/fesbud-2026/log?limit=3');
    const p2 = await api('GET /o/{slug}/log', danu, 'GET', `/o/fesbud-2026/log?limit=3&cursor=${p1.body.nextCursor}`);
    status(p1, 200); status(p2, 200); eq(p1.body.items.length, 3, 'isi halaman 1');
    expect(Math.min(...p1.body.items.map((x: any) => x.id)) > Math.max(...p2.body.items.map((x: any) => x.id)), 'halaman 2 tumpang tindih');
    const f = await api('GET /o/{slug}/log', danu, 'GET', '/o/fesbud-2026/log?action=access.denied');
    expect(f.body.items.length > 0 && f.body.items.every((x: any) => x.action === 'access.denied'), 'filter action');
  });
  await test('GET /o/{slug}/log', 'log tenant lain tidak ikut', async () => {
    const r = await api('GET /o/{slug}/log', danu, 'GET', '/o/fesbud-2026/log?limit=100');
    const ids = r.body.items.map((x: any) => x.id);
    const own = await sql(`SELECT id FROM activity_log WHERE org_id <> $1 AND id = ANY($2::bigint[])`, [ORG.fesbud, ids]);
    eq(own.length, 0, 'log tenant lain');
  });
  await test('GET /o/{slug}/log', 'limit/cursor bukan angka -> 400', async () => {
    status(await api('GET /o/{slug}/log', danu, 'GET', '/o/fesbud-2026/log?cursor=abc'), 400, 'VALIDATION_FAILED');
    status(await api('GET /o/{slug}/log', danu, 'GET', '/o/fesbud-2026/log?limit=500'), 400, 'VALIDATION_FAILED');
  });

  await test('PUT /o/{slug}/plan', 'admin/member -> 403; paket tidak dikenal -> 400', async () => {
    status(await api('PUT /o/{slug}/plan', rara, 'PUT', '/o/hima-if/plan', { plan: 'kampus' }), 403, 'FORBIDDEN_ROLE');
    status(await api('PUT /o/{slug}/plan', danu, 'PUT', '/o/fesbud-2026/plan', { plan: 'gold' }), 400, 'VALIDATION_FAILED');
  });
  await test('PUT /o/{slug}/plan', 'upgrade free -> pro: kuota naik, radar/badge/panik aktif, log 30 hari, plan.changed', async () => {
    const r = await api('PUT /o/{slug}/plan', danu, 'PUT', '/o/fesbud-2026/plan', { plan: 'pro' });
    status(r, 200); eq([r.body.org.plan, r.body.usage.boards.limit, r.body.plan.logDays, r.body.plan.features.radar], ['pro', 10, 30, true], 'pro');
    const l = await api('GET /o/{slug}/log', danu, 'GET', '/o/fesbud-2026/log?action=task.created&limit=100');
    expect(l.body.items.some((x: any) => Date.parse(x.createdAt) < Date.now() - 9 * 86400e3), 'log 10 hari lalu belum terlihat setelah upgrade');
    const p = await api('GET /o/{slug}/log', danu, 'GET', '/o/fesbud-2026/log?action=plan.changed');
    eq(p.body.items[0]?.meta?.to, 'pro', 'plan.changed');
  });
  await test('PUT /o/{slug}/plan', 'kampus: board tak terbatas (limit null)', async () => {
    const r = await api('PUT /o/{slug}/plan', andi, 'PUT', '/o/hima-if/plan', { plan: 'kampus' });
    status(r, 200); eq(r.body.usage.boards.limit, null, 'limit');
    await api('PUT /o/{slug}/plan', andi, 'PUT', '/o/hima-if/plan', { plan: 'pro' });
  });
  await test('PUT /o/{slug}/plan', 'downgrade saat pemakaian lewat batas -> QUOTA_BOARDS + quota.blocked', async () => {
    await api('EXTRA', danu, 'PATCH', `/o/fesbud-2026/boards/${FB2}`, { archived: false });
    const r = await api('PUT /o/{slug}/plan', danu, 'PUT', '/o/fesbud-2026/plan', { plan: 'free' });
    status(r, 403, 'QUOTA_BOARDS'); eq(r.body.error.details.limit, 2, 'limit');
    eq((await sql(`SELECT plan FROM organizations WHERE id = $1`, [ORG.fesbud]))[0].plan, 'pro', 'paket tidak berubah');
  });
  await test('PUT /o/{slug}/plan', 'downgrade anggota lewat batas -> QUOTA_MEMBERS', async () => {
    const o = await api('EXTRA', newbie, 'POST', '/orgs', { name: 'Panitia Besar', slug: 'panitia-besar' });
    await api('PUT /o/{slug}/plan', newbie, 'PUT', '/o/panitia-besar/plan', { plan: 'pro' });
    for (const f of fillers) await api('EXTRA', f, 'POST', '/orgs/join', { code: o.body.org.inviteCode });
    status(await api('PUT /o/{slug}/plan', newbie, 'PUT', '/o/panitia-besar/plan', { plan: 'free' }), 403, 'QUOTA_MEMBERS');
  });

  // ================================================== RADAR & INSPECTOR
  await test('GET /o/{slug}/radar', 'paket free -> 403 FEATURE_NOT_IN_PLAN', async () => {
    status(await api('GET /o/{slug}/radar', newbie, 'GET', '/o/panitia-tes/radar'), 403, 'FEATURE_NOT_IN_PLAN');
  });
  await test('GET /o/{slug}/radar', 'member -> 403; viewer & owner boleh', async () => {
    status(await api('GET /o/{slug}/radar', rara, 'GET', '/o/fesbud-2026/radar'), 403, 'FORBIDDEN_ROLE');
    status(await api('GET /o/{slug}/radar', viewer, 'GET', '/o/fesbud-2026/radar'), 200);
  });
  await test('GET /o/{slug}/radar', 'hitungan per hari, activeTotal, overload > 4', async () => {
    for (let i = 0; i < 5; i++) {
      await api('EXTRA', rara, 'POST', `/o/fesbud-2026/boards/${FB}/tasks`, { title: `Beban ${i}`, size: 'S', assigneeId: U.rara, dueDate: addDays(today, i % 2), col: 'dikerjain' });
    }
    const r = await api('GET /o/{slug}/radar', danu, 'GET', `/o/fesbud-2026/radar?from=${today}&days=3`); status(r, 200);
    eq(r.body.days, [today, addDays(today, 1), addDays(today, 2)], 'days'); eq(r.body.overloadThreshold, 4, 'threshold');
    const real = await sql(`SELECT due_date::text d FROM tasks WHERE org_id = $1 AND assignee_id = $2 AND col <> 'beres'`, [ORG.fesbud, U.rara]);
    const row = r.body.rows.find((x: any) => x.user.id === U.rara);
    eq(row.activeTotal, real.length, 'activeTotal'); eq(row.overload, real.length > 4, 'overload');
    eq(row.perDay, r.body.days.map((d: string) => real.filter((x) => x.d === d).length), 'perDay');
    expect(!r.body.rows.some((x: any) => x.user.id === U.andi), 'viewer ikut dihitung di radar');
  });
  await test('GET /o/{slug}/radar', 'days > 14 / from salah -> 400; default 7 hari', async () => {
    status(await api('GET /o/{slug}/radar', danu, 'GET', '/o/fesbud-2026/radar?days=15'), 400, 'VALIDATION_FAILED');
    status(await api('GET /o/{slug}/radar', danu, 'GET', '/o/fesbud-2026/radar?from=besok'), 400, 'VALIDATION_FAILED');
    eq((await api('GET /o/{slug}/radar', danu, 'GET', '/o/fesbud-2026/radar')).body.days.length, 7, 'default');
  });


  // ================================================== LINK TAMU & REKAP (fitur paket Kampus)
  const GL = (b = HB) => `/o/hima-if/boards/${b}/guest-link`;
  const RC = (b = HB) => `/o/hima-if/boards/${b}/recap`;
  const lastLog = async (org: string, action: string) =>
    (await sql(`SELECT count(*)::int n FROM activity_log WHERE org_id = $1 AND action = $2`, [org, action]))[0].n as number;

  await test('GET /o/{slug}/boards/{boardId}/guest-link', 'paket Pro -> 403 FEATURE_NOT_IN_PLAN', async () => {
    const r = await api('GET /o/{slug}/boards/{boardId}/guest-link', andi, 'GET', GL());
    status(r, 403, 'FEATURE_NOT_IN_PLAN'); eq(r.body.error.details, { feature: 'guest', plan: 'pro' }, 'details');
  });
  await test('POST /o/{slug}/boards/{boardId}/guest-link', 'paket Pro -> 403 FEATURE_NOT_IN_PLAN', async () => {
    status(await api('POST /o/{slug}/boards/{boardId}/guest-link', andi, 'POST', GL()), 403, 'FEATURE_NOT_IN_PLAN');
  });
  await test('GET /o/{slug}/boards/{boardId}/recap', 'paket Pro -> 403 FEATURE_NOT_IN_PLAN', async () => {
    const r = await api('GET /o/{slug}/boards/{boardId}/recap', maya, 'GET', RC());
    status(r, 403, 'FEATURE_NOT_IN_PLAN'); eq(r.body.error.details.feature, 'recap', 'feature');
  });
  status(await api('PUT /o/{slug}/plan', andi, 'PUT', '/o/hima-if/plan', { plan: 'kampus' }), 200);

  await test('GET /o/{slug}/boards/{boardId}/guest-link', 'member -> 403 FORBIDDEN_ROLE (GET/POST/DELETE)', async () => {
    status(await api('GET /o/{slug}/boards/{boardId}/guest-link', maya, 'GET', GL()), 403, 'FORBIDDEN_ROLE');
    status(await api('POST /o/{slug}/boards/{boardId}/guest-link', maya, 'POST', GL()), 403, 'FORBIDDEN_ROLE');
    status(await api('DELETE /o/{slug}/boards/{boardId}/guest-link', maya, 'DELETE', GL()), 403, 'FORBIDDEN_ROLE');
  });
  await test('GET /o/{slug}/boards/{boardId}/guest-link', 'belum ada link -> enabled false, token & createdAt null', async () => {
    const r = await api('GET /o/{slug}/boards/{boardId}/guest-link', andi, 'GET', GL()); status(r, 200);
    eq(r.body, { enabled: false, token: null, createdAt: null }, 'body');
  });
  let gtok = '';
  await test('POST /o/{slug}/boards/{boardId}/guest-link', 'buat link: 201, token 43 karakter base64url, log guest_link.created', async () => {
    const r = await api('POST /o/{slug}/boards/{boardId}/guest-link', andi, 'POST', GL()); status(r, 201);
    expect(r.body.enabled === true && /^[A-Za-z0-9_-]{43}$/.test(r.body.token) && r.body.createdAt, `body ${JSON.stringify(r.body)}`);
    gtok = r.body.token;
    const g = await api('GET /o/{slug}/boards/{boardId}/guest-link', rara, 'GET', GL()); status(g, 200);
    eq([g.body.enabled, g.body.token], [true, gtok], 'GET setelah dibuat (admin)');
    eq(await lastLog(ORG.hima, 'guest_link.created'), 1, 'log created');
  });
  await test('GET /guest/{token}', 'tanpa login: org.name + board + columns, tanpa members/email/taskCounts/recapAvailable', async () => {
    const r = await api('GET /guest/{token}', null, 'GET', `/guest/${gtok}`); status(r, 200);
    eq(Object.keys(r.body).sort(), ['board', 'columns', 'org'], 'kunci teratas');
    eq(r.body.org, { name: 'HIMA Informatika' }, 'org');
    eq(r.body.board.id, HB, 'board');
    expect(!('taskCounts' in r.body.board) && !('recapAvailable' in r.body.board), 'board bocor field internal');
    expect(!JSON.stringify(r.body).includes('@kerjain.test'), 'email ikut terkirim');
    const d = await api('GET /o/{slug}/boards/{boardId}', andi, 'GET', `/o/hima-if/boards/${HB}`);
    eq(r.body.columns, d.body.columns, 'kolom sama dengan detail board');
    const ids = r.body.columns.flatMap((c: any) => c.tasks.map((x: any) => x.boardId));
    expect(ids.every((b: string) => b === HB), 'ada task board lain');
  });
  await test('GET /guest/{token}', 'token salah / format aneh -> 404 NOT_FOUND', async () => {
    status(await api('GET /guest/{token}', null, 'GET', `/guest/${'A'.repeat(43)}`), 404, 'NOT_FOUND');
    status(await api('GET /guest/{token}', null, 'GET', '/guest/pendek'), 404, 'NOT_FOUND');
    status(await api('GET /guest/{token}', null, 'GET', `/guest/${gtok.slice(0, 42)}%27`), 404, 'NOT_FOUND');
  });
  await test('POST /o/{slug}/boards/{boardId}/guest-link', 'rotate oleh admin: token baru, token lama langsung 404, log guest_link.rotated', async () => {
    const r = await api('POST /o/{slug}/boards/{boardId}/guest-link', rara, 'POST', GL()); status(r, 201);
    expect(r.body.token !== gtok, 'token tidak berubah');
    status(await api('GET /guest/{token}', null, 'GET', `/guest/${gtok}`), 404, 'NOT_FOUND');
    gtok = r.body.token;
    status(await api('GET /guest/{token}', null, 'GET', `/guest/${gtok}`), 200);
    eq((await sql(`SELECT count(*)::int n FROM guest_links WHERE board_id = $1`, [HB]))[0].n, 1, 'satu link per board');
    eq(await lastLog(ORG.hima, 'guest_link.rotated'), 1, 'log rotated');
  });
  await test('POST /o/{slug}/boards/{boardId}/guest-link', 'board tenant lain lewat slug sendiri -> 404 + access.denied; bukan anggota -> 404', async () => {
    const before = await lastLog(ORG.hima, 'access.denied');
    status(await api('POST /o/{slug}/boards/{boardId}/guest-link', andi, 'POST', GL(FB)), 404, 'NOT_FOUND');
    status(await api('GET /o/{slug}/boards/{boardId}/guest-link', andi, 'GET', GL(NO_SUCH)), 404, 'NOT_FOUND');
    eq(await lastLog(ORG.hima, 'access.denied'), before + 2, 'access.denied');
    status(await api('GET /o/{slug}/boards/{boardId}/guest-link', danu, 'GET', GL()), 404, 'NOT_FOUND');
    eq((await sql(`SELECT count(*)::int n FROM guest_links WHERE board_id = $1`, [FB]))[0].n, 0, 'link board fesbud');
  });
  await test('GET /guest/{token}', 'paket turun ke Pro -> link mati (404); naik lagi ke Kampus -> hidup lagi', async () => {
    status(await api('PUT /o/{slug}/plan', andi, 'PUT', '/o/hima-if/plan', { plan: 'pro' }), 200);
    status(await api('GET /guest/{token}', null, 'GET', `/guest/${gtok}`), 404, 'NOT_FOUND');
    status(await api('PUT /o/{slug}/plan', andi, 'PUT', '/o/hima-if/plan', { plan: 'kampus' }), 200);
    status(await api('GET /guest/{token}', null, 'GET', `/guest/${gtok}`), 200);
  });
  await test('DELETE /o/{slug}/boards/{boardId}/guest-link', 'cabut: 204, token 404, GET kosong lagi; cabut ulang tetap 204, log revoked sekali', async () => {
    const r = await api('DELETE /o/{slug}/boards/{boardId}/guest-link', andi, 'DELETE', GL()); status(r, 204);
    status(await api('GET /guest/{token}', null, 'GET', `/guest/${gtok}`), 404, 'NOT_FOUND');
    eq((await api('GET /o/{slug}/boards/{boardId}/guest-link', andi, 'GET', GL())).body.enabled, false, 'enabled');
    status(await api('DELETE /o/{slug}/boards/{boardId}/guest-link', andi, 'DELETE', GL()), 204);
    eq(await lastLog(ORG.hima, 'guest_link.revoked'), 1, 'log revoked');
  });
  await test('DELETE /o/{slug}/boards/{boardId}/guest-link', 'board tenant lain -> 404', async () => {
    status(await api('DELETE /o/{slug}/boards/{boardId}/guest-link', andi, 'DELETE', GL(FB)), 404, 'NOT_FOUND');
  });
  // link aktif lagi untuk tes RLS di database di bawah
  status(await api('POST /o/{slug}/boards/{boardId}/guest-link', andi, 'POST', GL()), 201);

  // ---- rekap
  const boardOf = async (id: string) => (await api('GET /o/{slug}/boards/{boardId}', andi, 'GET', `/o/hima-if/boards/${id}`)).body.board;
  await test('GET /o/{slug}/boards/{boardId}/recap', 'acara belum lewat & tidak diarsip -> 409 RECAP_NOT_READY; hari H juga belum', async () => {
    status(await api('PATCH /o/{slug}/boards/{boardId}', andi, 'PATCH', `/o/hima-if/boards/${HB}`, { eventDate: addDays(today, 5) }), 200);
    const r = await api('GET /o/{slug}/boards/{boardId}/recap', maya, 'GET', RC());
    status(r, 409, 'RECAP_NOT_READY'); eq(r.body.error.details, { daysLeft: 5, archived: false }, 'details');
    eq((await boardOf(HB)).recapAvailable, false, 'recapAvailable');
    await api('PATCH /o/{slug}/boards/{boardId}', andi, 'PATCH', `/o/hima-if/boards/${HB}`, { eventDate: today });
    status(await api('GET /o/{slug}/boards/{boardId}/recap', maya, 'GET', RC()), 409, 'RECAP_NOT_READY');
  });
  await test('GET /o/{slug}/boards/{boardId}/recap', 'setelah hari H: 200, totals & per anggota cocok dengan database', async () => {
    await api('PATCH /o/{slug}/boards/{boardId}', andi, 'PATCH', `/o/hima-if/boards/${HB}`, { eventDate: addDays(today, -1) });
    const b = await boardOf(HB); eq([b.daysLeft, b.recapAvailable], [-1, true], 'board');
    const list = await api('GET /o/{slug}/boards', andi, 'GET', '/o/hima-if/boards');
    eq(list.body.items.find((x: any) => x.id === HB).recapAvailable, true, 'recapAvailable di daftar');
    const r = await api('GET /o/{slug}/boards/{boardId}/recap', maya, 'GET', RC()); status(r, 200);
    eq(r.body.board, { id: HB, name: b.name, eventName: b.eventName, eventDate: addDays(today, -1) }, 'board');
    const tasks = await sql(`SELECT id, col, assignee_id FROM tasks WHERE board_id = $1`, [HB]);
    const xps = await sql(`SELECT x.user_id, x.points FROM xp_ledger x JOIN tasks t ON t.id = x.task_id WHERE t.board_id = $1`, [HB]);
    const done = tasks.filter((x: any) => x.col === 'beres');
    eq(r.body.totals, { tasksDone: done.length, tasksTotal: tasks.length, xp: xps.reduce((a: number, x: any) => a + x.points, 0) }, 'totals');
    const per = new Map<string, { d: number; x: number }>();
    for (const x of done) if (x.assignee_id) { const m = per.get(x.assignee_id) ?? { d: 0, x: 0 }; m.d++; per.set(x.assignee_id, m); }
    for (const x of xps) { const m = per.get(x.user_id) ?? { d: 0, x: 0 }; m.x += x.points; per.set(x.user_id, m); }
    eq(r.body.members.map((m: any) => [m.user.id, m.tasksDone, m.xp]).sort(),
      [...per].map(([id, v]) => [id, v.d, v.x]).sort(), 'per anggota');
    const xs = r.body.members.map((m: any) => m.xp);
    eq(xs, [...xs].sort((a: number, c: number) => c - a), 'urut XP terbesar');
    expect(r.body.members.length > 0, 'members kosong, data seed berubah?');
  });
  await test('GET /o/{slug}/boards/{boardId}/recap', 'topBadge = badge terakhir di tenant ini; null kalau belum punya', async () => {
    await sql(`INSERT INTO user_badges (org_id, user_id, badge, awarded_at) VALUES ($1, $2, 'kalong', now() + interval '1 minute')
               ON CONFLICT (org_id, user_id, badge) DO UPDATE SET awarded_at = EXCLUDED.awarded_at`, [ORG.hima, U.maya]);
    const r = await api('GET /o/{slug}/boards/{boardId}/recap', andi, 'GET', RC()); status(r, 200);
    const byId = new Map(r.body.members.map((m: any) => [m.user.id, m.topBadge]));
    eq(byId.get(U.maya), { code: 'kalong', name: 'Kalong' }, 'maya');
    for (const [id, tb] of byId) {
      const n = (await sql(`SELECT count(*)::int n FROM user_badges WHERE org_id = $1 AND user_id = $2`, [ORG.hima, id]))[0].n;
      if (n === 0) eq(tb, null, `topBadge ${id}`);
    }
  });
  await test('GET /o/{slug}/boards/{boardId}/recap', 'board diarsip walau acaranya belum lewat -> 200', async () => {
    const b2 = await boardOf(HB2); expect(b2.daysLeft > 0 && b2.recapAvailable === false, `board2 ${JSON.stringify(b2)}`);
    status(await api('PATCH /o/{slug}/boards/{boardId}', andi, 'PATCH', `/o/hima-if/boards/${HB2}`, { archived: true }), 200);
    const r = await api('GET /o/{slug}/boards/{boardId}/recap', maya, 'GET', RC(HB2)); status(r, 200);
    eq(r.body.board.id, HB2, 'board');
    eq((await boardOf(HB2)).recapAvailable, true, 'recapAvailable');
    await api('PATCH /o/{slug}/boards/{boardId}', andi, 'PATCH', `/o/hima-if/boards/${HB2}`, { archived: false });
  });
  await test('GET /o/{slug}/boards/{boardId}/recap', 'board tenant lain -> 404 + access.denied; bukan anggota -> 404', async () => {
    const before = await lastLog(ORG.hima, 'access.denied');
    status(await api('GET /o/{slug}/boards/{boardId}/recap', andi, 'GET', RC(FB)), 404, 'NOT_FOUND');
    eq(await lastLog(ORG.hima, 'access.denied'), before + 1, 'access.denied');
    status(await api('GET /o/{slug}/boards/{boardId}/recap', danu, 'GET', RC()), 404, 'NOT_FOUND');
    status(await api('GET /o/{slug}/boards/{boardId}/recap', andi, 'GET', '/o/hima-if/boards/bukan-uuid/recap'), 404, 'NOT_FOUND');
  });
  await test('GET /o/{slug}/boards/{boardId}/recap', 'paket turun ke Pro: recapAvailable false walau acara lewat', async () => {
    status(await api('PUT /o/{slug}/plan', andi, 'PUT', '/o/hima-if/plan', { plan: 'pro' }), 200);
    eq((await boardOf(HB)).recapAvailable, false, 'recapAvailable');
    status(await api('PUT /o/{slug}/plan', andi, 'PUT', '/o/hima-if/plan', { plan: 'kampus' }), 200);
  });

  if (DEMO) {
    await test('GET /o/{slug}/_demo/inspector', 'visible = isi tenant ini, totalInDb = seluruh database', async () => {
      const r = await api('GET /o/{slug}/_demo/inspector', rara, 'GET', '/o/fesbud-2026/_demo/inspector'); status(r, 200);
      eq([r.body.session.dbRole, r.body.session.appOrgId, r.body.session.rlsEnabled], ['kerjain_app', ORG.fesbud, true], 'session');
      for (const tb of r.body.tables) {
        const own = (await sql(`SELECT count(*)::int n FROM ${tb.name} WHERE org_id = $1`, [ORG.fesbud]))[0].n;
        const all = (await sql(`SELECT count(*)::int n FROM ${tb.name}`))[0].n;
        eq([tb.visible, tb.totalInDb], [own, all], `tabel ${tb.name}`);
      }
      expect(r.body.lastDenied?.path, 'lastDenied kosong');
    });
    await test('GET /o/{slug}/_demo/inspector', 'viewer boleh; tenant lain -> 404', async () => {
      status(await api('GET /o/{slug}/_demo/inspector', viewer, 'GET', '/o/fesbud-2026/_demo/inspector'), 200);
      status(await api('GET /o/{slug}/_demo/inspector', sinta, 'GET', '/o/hima-if/_demo/inspector'), 404, 'NOT_FOUND');
    });
  } else {
    await test('GET /o/{slug}/_demo/inspector', 'DEMO_MODE mati -> 404', async () => {
      status(await api('GET /o/{slug}/_demo/inspector', rara, 'GET', '/o/fesbud-2026/_demo/inspector'), 404, 'NOT_FOUND');
    });
  }

  // ================================================== RLS langsung di database
  if (process.env.DATABASE_URL) {
    const app = new Client({ connectionString: process.env.DATABASE_URL });
    await app.connect();
    const inTx = async <R>(org: string | null, fn: () => Promise<R>) => {
      await app.query('BEGIN');
      try {
        await app.query("SELECT set_config('app.user_id', $1, true), set_config('app.org_id', $2, true)", [U.danu, org ?? '']);
        return await fn();
      } finally { await app.query('ROLLBACK'); }
    };
    await test('EXTRA', 'RLS: role aplikasi bukan superuser, bukan pemilik tabel, tanpa BYPASSRLS', async () => {
      const r = (await app.query(`SELECT rolsuper, rolbypassrls, current_user AS u,
        (SELECT tableowner FROM pg_tables WHERE tablename = 'tasks') AS owner FROM pg_roles WHERE rolname = current_user`)).rows[0];
      eq([r.u, r.rolsuper, r.rolbypassrls], ['kerjain_app', false, false], 'role'); expect(r.owner !== r.u, 'kerjain_app pemilik tabel');
    });
    await test('EXTRA', 'RLS: tanpa app.org_id tidak ada baris tenant yang terlihat', async () => {
      const n = await inTx(null, async () => (await app.query(`SELECT (SELECT count(*) FROM tasks)::int t, (SELECT count(*) FROM boards)::int b, (SELECT count(*) FROM xp_ledger)::int x`)).rows[0]);
      eq(n, { t: 0, b: 0, x: 0 }, 'baris');
    });
    await test('EXTRA', 'RLS: dengan app.org_id fesbud hanya baris fesbud; task HIMA tidak bisa dibaca/diubah/dihapus', async () => {
      await inTx(ORG.fesbud, async () => {
        const other = (await app.query(`SELECT count(*)::int n FROM tasks WHERE org_id <> $1`, [ORG.fesbud])).rows[0].n;
        eq(other, 0, 'baris tenant lain');
        eq((await app.query(`UPDATE tasks SET title = 'hack' WHERE id = $1`, [H(1)])).rowCount, 0, 'update');
        eq((await app.query(`DELETE FROM tasks WHERE id = $1`, [H(1)])).rowCount, 0, 'delete');
      });
    });
    await test('EXTRA', 'RLS: INSERT dengan org_id tenant lain ditolak database', async () => {
      let code = '';
      await inTx(ORG.fesbud, async () => {
        try { await app.query(`INSERT INTO boards (org_id, name, created_by) VALUES ($1, 'Selundupan', $2)`, [ORG.hima, U.danu]); }
        catch (e: any) { code = e.code; }
      });
      eq(code, '42501', 'kode error');
    });
    await test('EXTRA', 'RLS: link tamu HIMA tidak terlihat dari tenant lain; guest_resolve hanya memberi id tenant & board', async () => {
      await inTx(ORG.fesbud, async () => {
        eq((await app.query(`SELECT count(*)::int n FROM guest_links`)).rows[0].n, 0, 'guest_links terlihat');
      });
      const tokn = (await sql(`SELECT token FROM guest_links WHERE board_id = $1`, [HB]))[0].token;
      const g = await inTx(null, async () => (await app.query(`SELECT * FROM guest_resolve($1)`, [tokn])).rows);
      eq(g.map((x: any) => [x.org_id, x.board_id]), [[ORG.hima, HB]], 'guest_resolve');
      eq(await inTx(null, async () => (await app.query(`SELECT count(*)::int n FROM guest_resolve('salah')`)).rows[0].n), 0, 'token salah');
    });
    await test('EXTRA', 'RLS: SET LOCAL tidak terbawa ke transaksi berikutnya di koneksi yang sama', async () => {
      await app.query('BEGIN'); await app.query("SELECT set_config('app.org_id', $1, true)", [ORG.fesbud]); await app.query('COMMIT');
      eq((await app.query(`SELECT count(*)::int n FROM tasks`)).rows[0].n, 0, 'baris setelah commit');
    });
    await test('EXTRA', 'role aplikasi tidak bisa mengubah plan_limits dan tidak bisa create_org tanpa user', async () => {
      let a = ''; let b = '';
      try { await app.query(`UPDATE plan_limits SET max_boards = 999`); } catch (e: any) { a = e.code; }
      await app.query('BEGIN');
      try { await app.query(`SELECT create_org('Liar', 'org-liar')`); } catch (e: any) { b = e.message; }
      await app.query('ROLLBACK');
      eq([a, b], ['42501', 'NOT_AUTHENTICATED'], 'error');
    });
    await app.end();
  }

  // ================================================== ringkasan
  await admin.end();
  if (process.env.E2E_RECORD) writeFileSync(process.env.E2E_RECORD, JSON.stringify(recorded));

  const byOp = new Map<string, { pass: number; fail: number }>();
  for (const op of [...OPS, 'EXTRA']) byOp.set(op, { pass: 0, fail: 0 });
  for (const r of results) { const s = byOp.get(r.op)!; r.ok ? s.pass++ : s.fail++; }
  console.log('Hasil per endpoint:');
  let i = 0;
  for (const [op, s] of byOp) {
    const label = op === 'EXTRA' ? 'Lain-lain (body rusak, route tak ada, RLS di DB)' : `${String(++i).padStart(2)}. ${op}`;
    const mark = s.pass + s.fail === 0 ? 'BELUM DITES' : s.fail ? `GAGAL ${s.fail} dari ${s.pass + s.fail}` : `ok ${s.pass}/${s.pass}`;
    console.log(`  ${label.padEnd(52)} ${mark}`);
  }
  const failed = results.filter((r) => !r.ok);
  if (failed.length) {
    console.log('\nYang gagal:');
    for (const f of failed) console.log(`  x [${f.op}] ${f.name}\n      ${f.err}`);
  }
  const untested = OPS.filter((op) => byOp.get(op)!.pass + byOp.get(op)!.fail === 0);
  console.log(`\nTotal: ${results.length - failed.length}/${results.length} kasus lolos, ${OPS.length - untested.length}/${OPS.length} endpoint tercakup.`);
  process.exit(failed.length || untested.length ? 1 : 0);
}

main().catch((e) => { console.error('\n' + (e?.message ?? e)); process.exit(1); });
