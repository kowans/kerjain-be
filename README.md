# kerjain-be

API untuk **Kerjain**, task board SaaS multitenant untuk organisasi mahasiswa dan kepanitiaan.

## Stack (usulan)
- Node.js 20 + Express + TypeScript
- `pg` (node-postgres), query SQL langsung supaya `SET LOCAL app.org_id` per transaksi gampang dikontrol
- PostgreSQL 15+ di AWS RDS, auth JWT (bcrypt untuk password)

## Database
`db/schema.sql` berisi tabel, Row Level Security, fungsi `create_org` / `join_org`, dan trigger kuota paket.

```bash
psql "$ADMIN_DATABASE_URL" -f db/schema.sql
psql "$ADMIN_DATABASE_URL" -c "ALTER ROLE kerjain_app LOGIN PASSWORD '...'"
```
Aplikasi selalu konek sebagai `kerjain_app` (bukan pemilik tabel), sehingga RLS selalu berlaku.

## Alur setiap request ke /api/o/:slug/...
1. Verifikasi JWT, ambil `user_id`.
2. `BEGIN; SET LOCAL app.user_id = $user`.
3. Ubah slug jadi `org_id`, pastikan ada baris di `memberships` (kalau tidak: 404 + catat `access.denied`).
4. `SET LOCAL app.org_id = $org`, jalankan query, `COMMIT`.

Error `QUOTA_BOARDS` / `QUOTA_MEMBERS` dari database dibalas 403 dengan pesan ramah.

## Env
`DATABASE_URL` (kerjain_app), `JWT_SECRET`, `PORT`, `DEMO_MODE`, `CORS_ORIGIN`.
