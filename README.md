# kerjain-be

API untuk **Kerjain**, task board SaaS multitenant untuk organisasi mahasiswa dan kepanitiaan.
Kontrak lengkap ada di `openapi.yaml`.

## Stack
- Node.js 20 + Express + TypeScript (`tsx` untuk dev)
- `pg` (node-postgres), SQL langsung supaya `SET LOCAL` per transaksi gampang dikontrol
- PostgreSQL 16: lokal lewat Docker, production di AWS RDS
- JWT, `bcryptjs`, `zod`

Di production, backend jalan di AWS EC2 (Learner Lab) di belakang nginx, databasenya AWS RDS PostgreSQL.
Lihat bagian [Deploy ke AWS](#deploy-ke-aws-ec2--rds).

## Menjalankan di laptop
```bash
docker run -d --name kerjain-db -e POSTGRES_PASSWORD=admin -p 5432:5432 postgres:16
npm install
cp .env.example .env        # PowerShell: Copy-Item .env.example .env
npm run db:reset            # HAPUS data, pasang schema.sql, set password kerjain_app, isi seed.sql
npm run dev                 # http://localhost:4000/api
```
Akun demo dari `seed.sql` (password semuanya `kerjain123`, hanya untuk data seed): `rara@kerjain.test` (anggota dua tenant), `sinta@`, `bima@`, `danu@` (Ketua Festival Budaya), `andi@` (Ketua HIMA), `maya@`.

| Tenant | Slug | Paket | Kode undangan |
|---|---|---|---|
| HIMA Informatika | `hima-if` | Pro | `HIMAIF-3K9D` |
| Panitia Festival Budaya 2026 | `fesbud-2026` | Free (board sudah 2/2) | `FESBUD-7Q2K` |

Belum ada tenant seed yang memakai paket Kampus. Untuk mencoba Link Tamu dan Rekap Acara, login sebagai Ketua
(misalnya `andi@kerjain.test` di `hima-if`), lalu ganti paket ke Kampus lewat halaman Pengaturan atau `PUT /api/o/hima-if/plan`.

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
  routes/guest.ts       Link Tamu (kelola + halaman publik /guest/:token) dan Rekap Acara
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

## Link Tamu dan Rekap Acara
Dua fitur ini khusus paket Kampus. Di paket lain responsnya `403 FEATURE_NOT_IN_PLAN`.

| Method | Path | Siapa | Keterangan |
|---|---|---|---|
| GET | `/api/o/:slug/boards/:boardId/guest-link` | Ketua, Admin | Status link: `{ enabled, token, createdAt }` |
| POST | `/api/o/:slug/boards/:boardId/guest-link` | Ketua, Admin | Buat link, atau ganti token (token lama langsung mati) |
| DELETE | `/api/o/:slug/boards/:boardId/guest-link` | Ketua, Admin | Matikan link |
| GET | `/api/guest/:token` | Publik, tanpa login | Papan baca-saja untuk tamu (pembina, sponsor) |
| GET | `/api/o/:slug/boards/:boardId/recap` | Semua anggota | Rekap acara: total tugas selesai, total XP, dan kontribusi per anggota |

Rekap baru bisa dibuka setelah hari H lewat atau board diarsipkan. Sebelum itu responsnya `409 RECAP_NOT_READY`.
Frontend cukup membaca field `recapAvailable` di objek Board untuk tahu kapan tombol rekap boleh muncul.

## Tes end-to-end
Server harus jalan dulu (`npm run dev`), lalu di terminal lain:
```
npm run test:e2e
```
Skrip `scripts/e2e.ts` **mereset database** (`db:reset`) lalu menguji ke-36 operasi di `openapi.yaml`: jalur sukses, role,
kuota, isolasi tenant, validasi, request bersamaan (tangkap tugas, colek, board terakhir), dan RLS langsung di database
lewat `DATABASE_URL`. Di akhir keluar tabel hasil per endpoint dan jumlah kasus yang lolos.
Jangan jalankan ke database yang datanya mau disimpan, termasuk RDS yang dipakai untuk demo.

## Env
| Variabel | Isi |
|---|---|
| `DATABASE_URL` | Koneksi aplikasi sebagai role `kerjain_app` (kena RLS) |
| `ADMIN_DATABASE_URL` | Koneksi pemilik tabel. Hanya untuk `db:reset`/`db:seed` dan Isolation Inspector |
| `APP_DB_PASSWORD` | Password yang di-set ke `kerjain_app` saat `db:reset`, harus sama dengan di `DATABASE_URL` |
| `JWT_SECRET` | String acak panjang. Jangan pakai contoh dari `.env.example` di server |
| `PORT` | Default `4000` |
| `CORS_ORIGIN` | Origin frontend, default `http://localhost:3000` |
| `DEMO_MODE` | `true` menyalakan Isolation Inspector (`/api/o/:slug/_demo/inspector`). Selain itu endpoint-nya 404 |

## Deploy ke AWS (EC2 + RDS)
Susunan yang dipakai sekarang:

```
browser ──> nginx di EC2 (port 80)
              ├─ /      -> Next.js (kerjain-fe), port 3000, pm2 "kerjain-fe"
              └─ /api   -> Express (kerjain-be), port 4000
                              └─> AWS RDS PostgreSQL
```

Karena frontend dan API ada di origin yang sama, browser tidak kena CORS. `CORS_ORIGIN` tetap bisa diisi alamat publik EC2.

1. **RDS.** Buat instance PostgreSQL dan izinkan security group EC2 masuk ke port 5432. User master RDS dipakai untuk
   `ADMIN_DATABASE_URL`. Kalau RDS menolak koneksi tanpa SSL, tambahkan `?sslmode=no-verify` di kedua URL.
2. **EC2.** Pasang Node.js 20 atau lebih baru, nginx, dan pm2. Clone repo ini lalu isi `.env` dengan endpoint RDS,
   password yang kuat, dan `JWT_SECRET` baru.
3. **Database.** Sekali saja (atau tiap ingin mulai dari data seed lagi): `npm run db:reset`. Perintah ini menghapus semua data.
4. **Jalankan backend.**
   ```bash
   npm ci
   npm run build
   pm2 start dist/index.js --name kerjain-be
   pm2 save
   ```
   Cek dengan `curl http://localhost:4000/api/health`, hasilnya `{"ok":true}`.
5. **nginx.** Contoh blok server (route backend sudah diawali `/api`, jadi path diteruskan apa adanya):
   ```nginx
   server {
     listen 80;
     location /api/ {
       proxy_pass http://127.0.0.1:4000;
       proxy_set_header Host $host;
       proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
     }
     location / {
       proxy_pass http://127.0.0.1:3000;
       proxy_set_header Host $host;
       proxy_set_header Upgrade $http_upgrade;
       proxy_set_header Connection "upgrade";
     }
   }
   ```
6. **Frontend.** Lihat README `kerjain-fe`: build dengan `NEXT_PUBLIC_API_URL=/api`.

Catatan Learner Lab: lab mati otomatis saat sesi habis, dan IP publik EC2 bisa berganti setelah lab dinyalakan lagi
(kecuali pakai Elastic IP). pm2 perlu `pm2 startup` supaya proses ikut hidup lagi setelah instance di-restart.
Untuk demo, `DEMO_MODE=true` supaya menu Inspector di frontend bisa dipakai.
