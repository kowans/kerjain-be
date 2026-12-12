-- =====================================================================
-- Kerjain: skema database PostgreSQL (RDS)
-- Model multitenancy: shared database, shared schema, org_id + Row Level Security
-- Jalankan sebagai role admin/migrasi (pemilik tabel).
-- Aplikasi konek sebagai role kerjain_app (bukan pemilik tabel, tanpa BYPASSRLS),
-- jadi RLS selalu berlaku untuknya. Fungsi SECURITY DEFINER milik pemilik tabel
-- dipakai hanya untuk langkah sebelum tenant dipilih (buat/gabung organisasi) dan cek kuota.
-- Butuh PostgreSQL 15+ (ON DELETE SET NULL (kolom)).
-- =====================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;   -- gen_random_uuid()
CREATE EXTENSION IF NOT EXISTS citext;     -- email case-insensitive

-- ---------- Enum ----------
CREATE TYPE plan_tier     AS ENUM ('free', 'pro', 'kampus');
CREATE TYPE member_role   AS ENUM ('owner', 'admin', 'member', 'viewer');  -- Ketua, BPH, Staf, Pembina
CREATE TYPE task_column   AS ENUM ('ide', 'dikerjain', 'review', 'beres', 'butuh_bantuan');
CREATE TYPE task_size     AS ENUM ('S', 'M', 'L');
CREATE TYPE xp_reason     AS ENUM ('task_done', 'early_bonus', 'rescue', 'review', 'late_penalty');

-- ---------- Konteks request (diisi API dengan SET LOCAL di setiap transaksi) ----------
CREATE OR REPLACE FUNCTION app_org()  RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.org_id',  true), '')::uuid $$;
CREATE OR REPLACE FUNCTION app_user() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;

-- ---------- Tabel global (bukan milik satu tenant) ----------
CREATE TABLE plan_limits (
  plan          plan_tier PRIMARY KEY,
  max_boards    int,                 -- NULL = tak terbatas
  max_members   int NOT NULL,
  log_days      int NOT NULL,
  features      jsonb NOT NULL DEFAULT '{}'
);
INSERT INTO plan_limits VALUES
  ('free',   2,    15,  7,  '{"radar":false,"badges":false,"panic":false,"guest":false,"recap":false}'),
  ('pro',    10,   60,  30, '{"radar":true,"badges":true,"panic":true,"guest":false,"recap":false}'),
  ('kampus', NULL, 300, 90, '{"radar":true,"badges":true,"panic":true,"guest":true,"recap":true}');

CREATE TABLE users (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email          citext UNIQUE NOT NULL,
  password_hash  text NOT NULL,                 -- bcrypt
  display_name   text NOT NULL,
  avatar_color   text NOT NULL DEFAULT '#CE8690',
  created_at     timestamptz NOT NULL DEFAULT now()
);

-- ---------- Tenant ----------
CREATE TABLE organizations (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name         text NOT NULL,
  slug         text UNIQUE NOT NULL CHECK (slug ~ '^[a-z0-9-]{3,40}$'),
  plan         plan_tier NOT NULL DEFAULT 'free',
  invite_code  text UNIQUE NOT NULL,
  created_by   uuid NOT NULL REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE memberships (
  org_id     uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role       member_role NOT NULL DEFAULT 'member',
  division   text,                                -- contoh: Publikasi, Acara
  joined_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, user_id)
);

CREATE TABLE boards (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name         text NOT NULL,
  event_name   text,
  event_date   date,                              -- dasar countdown H-sekian & Mode Panik
  archived_at  timestamptz,
  created_by   uuid NOT NULL REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id)                             -- target FK komposit
);

CREATE TABLE tasks (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL,
  board_id     uuid NOT NULL,
  title        text NOT NULL,
  description  text,
  col          task_column NOT NULL DEFAULT 'ide',
  size         task_size NOT NULL DEFAULT 'M',
  position     int NOT NULL DEFAULT 0,            -- urutan di dalam kolom
  assignee_id  uuid,
  created_by   uuid NOT NULL REFERENCES users(id),
  due_date     date,
  done_at      timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  -- FK komposit: task tidak mungkin menempel ke board tenant lain
  FOREIGN KEY (org_id, board_id)    REFERENCES boards(org_id, id) ON DELETE CASCADE,
  -- assignee harus anggota tenant yang sama
  FOREIGN KEY (org_id, assignee_id) REFERENCES memberships(org_id, user_id) ON DELETE SET NULL (assignee_id)
);
CREATE INDEX tasks_board_col ON tasks (org_id, board_id, col, position);

CREATE TABLE xp_ledger (
  id          bigserial PRIMARY KEY,
  org_id      uuid NOT NULL,
  user_id     uuid NOT NULL,
  task_id     uuid,
  points      int NOT NULL,
  reason      xp_reason NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, user_id) REFERENCES memberships(org_id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, task_id) REFERENCES tasks(org_id, id) ON DELETE SET NULL (task_id)
);
CREATE INDEX xp_org_week ON xp_ledger (org_id, created_at);

CREATE TABLE user_badges (
  org_id      uuid NOT NULL,
  user_id     uuid NOT NULL,
  badge       text NOT NULL,                      -- gercep, penyelamat, kalong, anti_molor, tukang_review
  awarded_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, user_id, badge),
  FOREIGN KEY (org_id, user_id) REFERENCES memberships(org_id, user_id) ON DELETE CASCADE
);

CREATE TABLE nudges (                             -- fitur Colek
  id          bigserial PRIMARY KEY,
  org_id      uuid NOT NULL,
  task_id     uuid NOT NULL,
  from_user   uuid NOT NULL,
  to_user     uuid NOT NULL,
  message     text NOT NULL,
  read_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, task_id)   REFERENCES tasks(org_id, id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, from_user) REFERENCES memberships(org_id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, to_user)   REFERENCES memberships(org_id, user_id) ON DELETE CASCADE
);
CREATE INDEX nudges_inbox ON nudges (org_id, to_user, read_at);

CREATE TABLE activity_log (
  id           bigserial PRIMARY KEY,
  org_id       uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  actor_id     uuid REFERENCES users(id) ON DELETE SET NULL,
  action       text NOT NULL,     -- task.moved, board.created, member.joined, access.denied, quota.blocked
  target_type  text,
  target_id    text,
  meta         jsonb NOT NULL DEFAULT '{}',
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX log_org_time ON activity_log (org_id, created_at DESC);

CREATE TABLE guest_links (                        -- Link Tamu: papan baca-saja tanpa login
  org_id      uuid NOT NULL,
  board_id    uuid NOT NULL,
  token       text UNIQUE NOT NULL,               -- 32 byte acak, base64url (43 karakter)
  created_by  uuid NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, board_id),                 -- satu link aktif per board; cabut = hapus baris
  FOREIGN KEY (org_id, board_id) REFERENCES boards(org_id, id) ON DELETE CASCADE
);

-- =====================================================================
-- Row Level Security
-- =====================================================================
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['boards','tasks','xp_ledger','user_badges','nudges','activity_log','guest_links'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (org_id = app_org()) WITH CHECK (org_id = app_org())', t);
  END LOOP;
END $$;

-- memberships: baris tenant aktif, ditambah keanggotaan milik user sendiri (untuk halaman "Pilih organisasi")
ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
CREATE POLICY m_read  ON memberships FOR SELECT USING (org_id = app_org() OR user_id = app_user());
CREATE POLICY m_write ON memberships FOR ALL    USING (org_id = app_org()) WITH CHECK (org_id = app_org());

-- organizations: tenant aktif atau organisasi tempat user jadi anggota
ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;
CREATE POLICY o_read  ON organizations FOR SELECT USING (
  id = app_org() OR EXISTS (SELECT 1 FROM memberships m WHERE m.org_id = organizations.id AND m.user_id = app_user()));
CREATE POLICY o_write ON organizations FOR UPDATE USING (id = app_org()) WITH CHECK (id = app_org());

-- =====================================================================
-- Fungsi SECURITY DEFINER untuk langkah yang terjadi sebelum tenant dipilih
-- =====================================================================
CREATE OR REPLACE FUNCTION create_org(p_name text, p_slug text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_org uuid;
BEGIN
  IF app_user() IS NULL THEN RAISE EXCEPTION 'NOT_AUTHENTICATED'; END IF;
  INSERT INTO organizations (name, slug, invite_code, created_by)
  VALUES (p_name, p_slug, upper(left(p_slug, 6)) || '-' || upper(substr(md5(random()::text), 1, 4)), app_user())
  RETURNING id INTO v_org;
  INSERT INTO memberships (org_id, user_id, role) VALUES (v_org, app_user(), 'owner');
  RETURN v_org;
END $$;

CREATE OR REPLACE FUNCTION join_org(p_code text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_org uuid;
BEGIN
  IF app_user() IS NULL THEN RAISE EXCEPTION 'NOT_AUTHENTICATED'; END IF;
  SELECT id INTO v_org FROM organizations WHERE invite_code = upper(p_code);
  IF v_org IS NULL THEN RAISE EXCEPTION 'INVITE_NOT_FOUND'; END IF;
  -- sudah anggota: jangan INSERT, karena trigger kuota jalan sebelum ON CONFLICT dan akan menolak org yang penuh
  IF EXISTS (SELECT 1 FROM memberships WHERE org_id = v_org AND user_id = app_user()) THEN RETURN v_org; END IF;
  INSERT INTO memberships (org_id, user_id, role) VALUES (v_org, app_user(), 'member');
  RETURN v_org;
END $$;

-- Tamu tidak punya user maupun tenant. Fungsi ini HANYA menerjemahkan token ke tenant + board
-- (dan memastikan paketnya masih punya fitur guest). Setelah itu API membuka transaksi dengan
-- app.org_id = tenant tersebut, jadi data board tetap dibaca lewat RLS seperti biasa.
CREATE OR REPLACE FUNCTION guest_resolve(p_token text)
RETURNS TABLE (org_id uuid, board_id uuid, org_name text, plan plan_tier)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT g.org_id, g.board_id, o.name, o.plan
    FROM guest_links g
    JOIN organizations o ON o.id = g.org_id
    JOIN plan_limits pl ON pl.plan = o.plan
   WHERE g.token = p_token AND (pl.features->>'guest')::boolean
$$;

-- =====================================================================
-- Kuota paket (lapisan kedua; API juga mengecek lebih dulu)
-- =====================================================================
CREATE OR REPLACE FUNCTION enforce_quota() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_limit int; v_used int;
BEGIN
  -- Kunci baris organisasi supaya dua INSERT bersamaan tidak sama-sama lolos di slot terakhir:
  -- yang kedua menunggu yang pertama selesai, lalu menghitung ulang.
  PERFORM 1 FROM organizations WHERE id = NEW.org_id FOR UPDATE;
  IF TG_TABLE_NAME = 'boards' THEN
    SELECT pl.max_boards INTO v_limit FROM organizations o JOIN plan_limits pl ON pl.plan = o.plan WHERE o.id = NEW.org_id;
    SELECT count(*) INTO v_used FROM boards WHERE org_id = NEW.org_id AND archived_at IS NULL;
    IF v_limit IS NOT NULL AND v_used >= v_limit THEN RAISE EXCEPTION 'QUOTA_BOARDS'; END IF;
  ELSE
    SELECT pl.max_members INTO v_limit FROM organizations o JOIN plan_limits pl ON pl.plan = o.plan WHERE o.id = NEW.org_id;
    SELECT count(*) INTO v_used FROM memberships WHERE org_id = NEW.org_id;
    IF v_used >= v_limit THEN RAISE EXCEPTION 'QUOTA_MEMBERS'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER boards_quota      BEFORE INSERT ON boards      FOR EACH ROW EXECUTE FUNCTION enforce_quota();
CREATE TRIGGER memberships_quota BEFORE INSERT ON memberships FOR EACH ROW EXECUTE FUNCTION enforce_quota();

-- =====================================================================
-- Role aplikasi
-- =====================================================================
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kerjain_app') THEN CREATE ROLE kerjain_app NOLOGIN; END IF;
END $$;
-- lalu: ALTER ROLE kerjain_app LOGIN PASSWORD '<dari env, jangan di-commit>';
GRANT USAGE ON SCHEMA public TO kerjain_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO kerjain_app;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO kerjain_app;
GRANT EXECUTE ON FUNCTION create_org(text, text), join_org(text), guest_resolve(text), app_org(), app_user() TO kerjain_app;
REVOKE INSERT, UPDATE, DELETE ON plan_limits FROM kerjain_app;
