# kerjain-be

API untuk **Kerjain**, task board SaaS multitenant untuk organisasi mahasiswa dan kepanitiaan.
Kontrak lengkap ada di `openapi.yaml`.

## Stack
- Node.js 20 + Express + TypeScript (`tsx` untuk dev)
- `pg` (node-postgres), SQL langsung supaya `SET LOCAL` per transaksi gampang dikontrol
- PostgreSQL 16 (lokal lewat Docker, nanti AWS RDS), JWT, `bcryptjs`, `zod`

## Menjalankan di laptop
```bash
docker run -d --name kerjain-db -e POSTGRES_PASSWORD=admin -p 5432:5432 postgres:16
npm install
cp .env.example .env        # PowerShell: Copy-Item .env.example .env
npm run db:reset            # HAPUS data, pasang schema.sql, set password kerjain_app, isi seed.sql
npm run dev                 # http://localhost:4000/api
```
Akun demo (password semua `kerjain123`): `rara@kerjain.test` (anggota dua tenant), `sinta@`, `bima@`, `danu@` (Ketua Festival Budaya), `andi@` (Ketua HIMA), `maya@`.

| Tenant | Slug | Paket | Kode undangan |
|---|---|---|---|
| HIMA Informatika | `hima-if` | Pro | `HIMAIF-3K9D` |
| Panitia Festival Budaya 2026 | `fesbud-2026` | Free (board sudah 2/2) | `FESBUD-7Q2K` |

## Struktur
```
src/
  index.ts              app Express, error handler format { error: { code, message, details } }
  config.ts             baca .env
  db.ts                 pool kerjain_app + withTx(): transaksi + SET LOCAL app.user_id / app.org_id
  middleware/auth.ts    requireAuth (JWT) + signToken
  middleware/tenant.ts  tenantRoute(): slug -> org + role, SET LOCAL app.org_id, audit access.denied / quota.blocked
  lib/errors.ts         ApiError + terjemahan error PostgreSQL (QUOTA_*, unique, RLS) ke kode kontrak
  lib/http.ts           ah() untuk handler async, parseBody() dengan zod
  routes/auth.ts        POST /auth/register, POST /auth/login, GET /auth/me
  routes/orgs.ts        POST /orgs, POST /orgs/join, GET /o/:slug
  routes/boards.ts      board: list, buat (cek role + kuota), detail kanban, ubah/arsip
  routes/tasks.ts       tugas: buat, detail, ubah, hapus, move + XP (404 + access.denied untuk task tenant lain)
  routes/people.ts      leaderboard (week/all), anggota (email hanya untuk Ketua/Admin), profil, ubah role/divisi, keluar/keluarkan
  routes/admin.ts       pengaturan + rotasi kode undangan, ganti paket (cek kuota saat downgrade), activity log
  routes/help.ts        lempar/tangkap tugas (+10 XP rescue), colek (maks 3/kartu/hari WIB), notifikasi + tandai dibaca
  routes/insight.ts     Workload Radar (fitur paket, owner/admin/viewer), Isolation Inspector (hanya DEMO_MODE=true)
  lib/xp.ts             nilai XP, level, cek badge
scripts/db.ts           npm run db:reset / db:seed
db/schema.sql, db/seed.sql
```

## Aturan saat menambah route tenant
1. Selalu lewat `tenantRoute(async (req, res, t) => ...)`. Pakai `t.db` untuk query, jangan `pool` langsung.
2. Cek role dengan `t.requireRole('owner', 'admin')`.
3. Tulis jejak penting dengan `t.log({ action: 'task.moved', targetType: 'task', targetId, meta })`.
4. **Query ke `memberships` di route tenant wajib menambah `m.org_id = $orgId`.** Policy RLS memberships juga
   mengizinkan keanggotaan user sendiri di organisasi lain (dibutuhkan `/auth/me`). Tanpa filter itu, angka
   seperti leaderboard bisa dobel untuk orang yang ikut dua tenant.
5. Error yang perlu dicatat walaupun transaksi gagal: lempar `ApiError` dengan argumen `audit`
   (lihat `routes/tasks.ts`); `tenantRoute` menulisnya di transaksi terpisah.

## Endpoint yang sudah ada vs belum
Semua 36 operasi di `openapi.yaml` sudah ada: auth, orgs, boards, tasks (+ move/XP), throw/catch, colek & notifikasi,
leaderboard, anggota & role, pengaturan, ganti paket, activity log, radar, Isolation Inspector, Link Tamu, Rekap Acara.

Aturan role:
- Ubah role: hanya Ketua (owner). Admin hanya boleh ubah divisi. Ketua terakhir tidak bisa turun/keluar (`LAST_OWNER`).
- Keluarkan anggota: Ketua; anggota biasa hanya bisa keluar sendiri.
- Kode undangan hanya terlihat oleh Ketua/Admin; rotasi hanya Ketua.
- Downgrade paket ditolak `QUOTA_BOARDS`/`QUOTA_MEMBERS` kalau pemakaian melebihi batas paket tujuan (dicatat `quota.blocked`).
- Lempar, tangkap, colek: owner/admin/member (viewer tidak). Radar: owner/admin/viewer, paket Pro/Kampus.
- Tangkap: kartu harus di `butuh_bantuan` dan bukan milik sendiri; pemilik pindah ke penangkap, kartu ke `dikerjain`.
  Baris dikunci (`FOR UPDATE`) supaya dua orang yang menangkap bersamaan tidak sama-sama dapat XP. Batas colek juga begitu.
- Isolation Inspector: `visible` dihitung lewat koneksi `kerjain_app` (kena RLS), `totalInDb` lewat `ADMIN_DATABASE_URL`.
  Kalau `ADMIN_DATABASE_URL` kosong, `totalInDb` bernilai null. Kalau `DEMO_MODE` bukan `true`, endpoint ini 404.
- Link Tamu (paket Kampus): kelola link hanya Ketua/Admin. `GET /api/guest/:token` satu-satunya route data tanpa login.
  Fungsi `guest_resolve` (SECURITY DEFINER) hanya menerjemahkan token ke tenant + board; datanya tetap dibaca lewat RLS
  dengan `app.org_id` tenant itu. Token dirotasi = token lama mati. Paket turun dari Kampus = link ikut mati (404).
- Rekap Acara (paket Kampus, semua role): terbuka setelah hari H (`daysLeft < 0`) atau setelah board diarsipkan,
  selain itu `409 RECAP_NOT_READY`. Field `recapAvailable` di Board memberi tahu frontend kapan tombolnya boleh muncul.

Aturan XP ada di `src/routes/tasks.ts` (route `/move`) dan `src/lib/xp.ts` (level & badge).

## Tes end-to-end
Server harus jalan dulu (`npm run dev`), lalu di terminal lain:
```
npm run test:e2e
```
Skrip `scripts/e2e.ts` **mereset database** (`db:reset`) lalu menjalankan 136 kasus untuk ke-36 operasi di `openapi.yaml`:
sukses, role, kuota, isolasi tenant, validasi, request bersamaan (tangkap tugas, colek, board terakhir), dan RLS langsung
di database lewat `DATABASE_URL`. Di akhir keluar tabel hasil per endpoint. Jangan jalankan ke database yang datanya mau disimpan.

## Env
`DATABASE_URL` (kerjain_app), `ADMIN_DATABASE_URL` (hanya untuk db:reset/seed & inspector),
`APP_DB_PASSWORD`, `JWT_SECRET`, `PORT`, `CORS_ORIGIN`, `DEMO_MODE`.
