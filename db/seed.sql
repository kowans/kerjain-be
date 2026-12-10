-- =====================================================================
-- Seed demo Kerjain: dua tenant untuk adegan isolasi
--   HIMA Informatika (paket Pro)            slug hima-if      kode HIMAIF-3K9D
--   Panitia Festival Budaya 2026 (Free)     slug fesbud-2026  kode FESBUD-7Q2K
-- Semua akun password-nya: kerjain123
-- Rara anggota KEDUA tenant (admin di HIMA, staf di Festival Budaya).
-- Jalankan sebagai admin (pemilik tabel), lewat: npm run db:reset
-- =====================================================================

INSERT INTO users (id, email, password_hash, display_name, avatar_color) VALUES
  ('0b1c2d3e-0000-4000-8000-000000000001', 'rara@kerjain.test',  '$2a$10$oWF5x2oDbzLgj8iVmYWqlO76OezKVShPV0KUXNjPyMfmtDjpKs5vq', 'Rara Anindita', '#8DACBA'),
  ('51000000-0000-4000-8000-000000000001', 'sinta@kerjain.test', '$2a$10$oWF5x2oDbzLgj8iVmYWqlO76OezKVShPV0KUXNjPyMfmtDjpKs5vq', 'Sinta Nuraini', '#CE8690'),
  ('b1000000-0000-4000-8000-000000000001', 'bima@kerjain.test',  '$2a$10$oWF5x2oDbzLgj8iVmYWqlO76OezKVShPV0KUXNjPyMfmtDjpKs5vq', 'Bima Saputra',  '#CCD2AB'),
  ('d1000000-0000-4000-8000-000000000001', 'danu@kerjain.test',  '$2a$10$oWF5x2oDbzLgj8iVmYWqlO76OezKVShPV0KUXNjPyMfmtDjpKs5vq', 'Danu Pratama',  '#c49a87'),
  ('a1000000-0000-4000-8000-000000000001', 'andi@kerjain.test',  '$2a$10$oWF5x2oDbzLgj8iVmYWqlO76OezKVShPV0KUXNjPyMfmtDjpKs5vq', 'Andi Wijaya',   '#777F5D'),
  ('4a000000-0000-4000-8000-000000000001', 'maya@kerjain.test',  '$2a$10$oWF5x2oDbzLgj8iVmYWqlO76OezKVShPV0KUXNjPyMfmtDjpKs5vq', 'Maya Lestari',  '#A47864');

INSERT INTO organizations (id, name, slug, plan, invite_code, created_by) VALUES
  ('a90f0000-0000-4000-8000-0000000000c3', 'HIMA Informatika',             'hima-if',     'pro',  'HIMAIF-3K9D', 'a1000000-0000-4000-8000-000000000001'),
  ('7c1e9a40-0000-4000-8000-0000000000b2', 'Panitia Festival Budaya 2026', 'fesbud-2026', 'free', 'FESBUD-7Q2K', 'd1000000-0000-4000-8000-000000000001');

INSERT INTO memberships (org_id, user_id, role, division) VALUES
  ('a90f0000-0000-4000-8000-0000000000c3', 'a1000000-0000-4000-8000-000000000001', 'owner',  'BPH'),
  ('a90f0000-0000-4000-8000-0000000000c3', '0b1c2d3e-0000-4000-8000-000000000001', 'admin',  'Kaderisasi'),
  ('a90f0000-0000-4000-8000-0000000000c3', '4a000000-0000-4000-8000-000000000001', 'member', 'Media'),
  ('7c1e9a40-0000-4000-8000-0000000000b2', 'd1000000-0000-4000-8000-000000000001', 'owner',  'Inti'),
  ('7c1e9a40-0000-4000-8000-0000000000b2', '51000000-0000-4000-8000-000000000001', 'member', 'Publikasi'),
  ('7c1e9a40-0000-4000-8000-0000000000b2', '0b1c2d3e-0000-4000-8000-000000000001', 'member', 'Acara'),
  ('7c1e9a40-0000-4000-8000-0000000000b2', 'b1000000-0000-4000-8000-000000000001', 'member', 'Logistik');

-- Festival Budaya (Free) sengaja diisi 2 board = kuota penuh, untuk adegan "board ketiga ditolak"
INSERT INTO boards (id, org_id, name, event_name, event_date, created_by) VALUES
  ('d4e50000-0000-4000-8000-000000000010', '7c1e9a40-0000-4000-8000-0000000000b2', 'Acara Utama',     'Festival Budaya', '2026-12-22', 'd1000000-0000-4000-8000-000000000001'),
  ('d4e50000-0000-4000-8000-000000000011', '7c1e9a40-0000-4000-8000-0000000000b2', 'Sponsorship',     NULL,              NULL,         'd1000000-0000-4000-8000-000000000001'),
  ('e1000000-0000-4000-8000-000000000001', 'a90f0000-0000-4000-8000-0000000000c3', 'Proker Desember', 'Seminar Karier', '2026-12-19', 'a1000000-0000-4000-8000-000000000001'),
  ('e1000000-0000-4000-8000-000000000002', 'a90f0000-0000-4000-8000-0000000000c3', 'Makrab Angkatan', 'Makrab 2026',    '2027-01-17', 'a1000000-0000-4000-8000-000000000001');

INSERT INTO tasks (id, org_id, board_id, title, description, col, size, position, assignee_id, created_by, due_date, done_at) VALUES
  -- Festival Budaya
  ('70000000-0000-4000-8000-000000000001', '7c1e9a40-0000-4000-8000-0000000000b2', 'd4e50000-0000-4000-8000-000000000010', 'Konsep merch kaos panitia', NULL, 'ide', 'M', 0, 'd1000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001', CURRENT_DATE + 17, NULL),
  ('70000000-0000-4000-8000-000000000002', '7c1e9a40-0000-4000-8000-0000000000b2', 'd4e50000-0000-4000-8000-000000000010', 'Ide games ice breaking', NULL, 'ide', 'S', 1, '0b1c2d3e-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001', CURRENT_DATE + 8, NULL),
  ('70000000-0000-4000-8000-000000000003', '7c1e9a40-0000-4000-8000-0000000000b2', 'd4e50000-0000-4000-8000-000000000010', 'Booking venue GOR kampus', 'Konfirmasi ke biro umum, bawa surat peminjaman', 'dikerjain', 'L', 0, 'b1000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001', CURRENT_DATE + 1, NULL),
  ('70000000-0000-4000-8000-000000000004', '7c1e9a40-0000-4000-8000-0000000000b2', 'd4e50000-0000-4000-8000-000000000010', 'Desain poster utama', 'Ukuran A3 dan IG feed', 'dikerjain', 'M', 1, '51000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001', CURRENT_DATE + 4, NULL),
  ('70000000-0000-4000-8000-000000000005', '7c1e9a40-0000-4000-8000-0000000000b2', 'd4e50000-0000-4000-8000-000000000011', 'Proposal sponsor bank', NULL, 'dikerjain', 'L', 0, 'b1000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001', CURRENT_DATE - 1, NULL),
  ('70000000-0000-4000-8000-000000000006', '7c1e9a40-0000-4000-8000-0000000000b2', 'd4e50000-0000-4000-8000-000000000010', 'Rundown acara versi 2', NULL, 'review', 'M', 0, '0b1c2d3e-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001', CURRENT_DATE + 5, NULL),
  ('70000000-0000-4000-8000-000000000007', '7c1e9a40-0000-4000-8000-0000000000b2', 'd4e50000-0000-4000-8000-000000000010', 'Open recruitment volunteer', NULL, 'beres', 'L', 0, '51000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001', CURRENT_DATE - 2, now() - interval '3 days'),
  -- HIMA Informatika
  ('71000000-0000-4000-8000-000000000001', 'a90f0000-0000-4000-8000-0000000000c3', 'e1000000-0000-4000-8000-000000000001', 'Hubungi 3 pembicara alumni', NULL, 'dikerjain', 'L', 0, 'a1000000-0000-4000-8000-000000000001', 'a1000000-0000-4000-8000-000000000001', CURRENT_DATE + 2, NULL),
  ('71000000-0000-4000-8000-000000000002', 'a90f0000-0000-4000-8000-0000000000c3', 'e1000000-0000-4000-8000-000000000001', 'Form pendaftaran peserta', NULL, 'review', 'S', 0, '0b1c2d3e-0000-4000-8000-000000000001', 'a1000000-0000-4000-8000-000000000001', CURRENT_DATE + 3, NULL),
  ('71000000-0000-4000-8000-000000000003', 'a90f0000-0000-4000-8000-0000000000c3', 'e1000000-0000-4000-8000-000000000001', 'Feed IG countdown seminar', NULL, 'beres', 'M', 0, '4a000000-0000-4000-8000-000000000001', 'a1000000-0000-4000-8000-000000000001', CURRENT_DATE - 1, now() - interval '2 days'),
  ('71000000-0000-4000-8000-000000000004', 'a90f0000-0000-4000-8000-0000000000c3', 'e1000000-0000-4000-8000-000000000002', 'Survei lokasi villa', NULL, 'ide', 'L', 0, NULL, 'a1000000-0000-4000-8000-000000000001', CURRENT_DATE + 20, NULL),
  ('71000000-0000-4000-8000-000000000005', 'a90f0000-0000-4000-8000-0000000000c3', 'e1000000-0000-4000-8000-000000000002', 'Hitung iuran per orang', NULL, 'butuh_bantuan', 'M', 0, '0b1c2d3e-0000-4000-8000-000000000001', 'a1000000-0000-4000-8000-000000000001', CURRENT_DATE + 10, NULL);

-- XP minggu ini (supaya leaderboard langsung terisi)
INSERT INTO xp_ledger (org_id, user_id, task_id, points, reason, created_at) VALUES
  ('7c1e9a40-0000-4000-8000-0000000000b2', '51000000-0000-4000-8000-000000000001', '70000000-0000-4000-8000-000000000007', 50,  'task_done',   now() - interval '3 days'),
  ('7c1e9a40-0000-4000-8000-0000000000b2', '51000000-0000-4000-8000-000000000001', NULL, 270, 'task_done',   now() - interval '1 hour'),
  ('7c1e9a40-0000-4000-8000-0000000000b2', '0b1c2d3e-0000-4000-8000-000000000001', NULL, 260, 'task_done',   now() - interval '1 hour'),
  ('7c1e9a40-0000-4000-8000-0000000000b2', 'b1000000-0000-4000-8000-000000000001', NULL, 180, 'task_done',   now() - interval '1 hour'),
  ('7c1e9a40-0000-4000-8000-0000000000b2', 'd1000000-0000-4000-8000-000000000001', NULL, 90,  'task_done',   now() - interval '1 hour'),
  ('a90f0000-0000-4000-8000-0000000000c3', '4a000000-0000-4000-8000-000000000001', '71000000-0000-4000-8000-000000000003', 25, 'task_done', now() - interval '2 days'),
  ('a90f0000-0000-4000-8000-0000000000c3', '4a000000-0000-4000-8000-000000000001', '71000000-0000-4000-8000-000000000003', 5,  'early_bonus', now() - interval '2 days'),
  ('a90f0000-0000-4000-8000-0000000000c3', '4a000000-0000-4000-8000-000000000001', NULL, 180, 'task_done', now() - interval '1 hour'),
  ('a90f0000-0000-4000-8000-0000000000c3', 'a1000000-0000-4000-8000-000000000001', NULL, 150, 'task_done', now() - interval '1 hour'),
  ('a90f0000-0000-4000-8000-0000000000c3', '0b1c2d3e-0000-4000-8000-000000000001', NULL, 120, 'task_done', now() - interval '1 hour');

INSERT INTO user_badges (org_id, user_id, badge) VALUES
  ('a90f0000-0000-4000-8000-0000000000c3', '4a000000-0000-4000-8000-000000000001', 'gercep');

INSERT INTO nudges (org_id, task_id, from_user, to_user, message) VALUES
  ('7c1e9a40-0000-4000-8000-0000000000b2', '70000000-0000-4000-8000-000000000003', '0b1c2d3e-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', 'Kartu ini kangen kamu. Booking venue GOR kampus masih di Dikerjain.'),
  ('7c1e9a40-0000-4000-8000-0000000000b2', '70000000-0000-4000-8000-000000000005', '51000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', 'Deadline-nya udah ngetuk pintu.');

INSERT INTO activity_log (org_id, actor_id, action, target_type, target_id, meta) VALUES
  ('7c1e9a40-0000-4000-8000-0000000000b2', '51000000-0000-4000-8000-000000000001', 'task.moved', 'task', '70000000-0000-4000-8000-000000000007', '{"from":"review","to":"beres","title":"Open recruitment volunteer"}'),
  ('a90f0000-0000-4000-8000-0000000000c3', '4a000000-0000-4000-8000-000000000001', 'task.moved', 'task', '71000000-0000-4000-8000-000000000003', '{"from":"review","to":"beres","title":"Feed IG countdown seminar"}');
