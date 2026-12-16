-- ============================================================
-- SPNB DIGITAL - Skema database (SQLite)
-- Port dari supabase/migrations/202610120001_initial_schema.sql
-- Perbedaan: tipe Postgres -> SQLite, CHECK dipertahankan,
-- UUID dibuat di aplikasi, timestamp disimpan sebagai TEXT ISO.
-- ============================================================

PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

-- ------------------------------------------------------------
-- Akun & peran
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS accounts (
  user_id       TEXT PRIMARY KEY,
  display_name  TEXT,
  phone_e164    TEXT,
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS account_roles (
  user_id     TEXT NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
  role        TEXT NOT NULL CHECK (role IN ('admin', 'reseller', 'owner')),
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, role)
);

-- ------------------------------------------------------------
-- Reseller
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS resellers (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  city        TEXT,
  phone_e164  TEXT,
  status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'closed')),
  created_by  TEXT REFERENCES accounts(user_id),
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS reseller_members (
  reseller_id TEXT NOT NULL REFERENCES resellers(id) ON DELETE CASCADE,
  user_id     TEXT NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (reseller_id, user_id)
);

-- ------------------------------------------------------------
-- Bisnis & profil publik
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS businesses (
  id                TEXT PRIMARY KEY,
  owner_id          TEXT NOT NULL REFERENCES accounts(user_id),
  status            TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'hidden', 'suspended')),
  name              TEXT NOT NULL CHECK (length(name) BETWEEN 2 AND 120),
  description       TEXT CHECK (description IS NULL OR length(description) <= 500),
  logo_url          TEXT,
  cover_url         TEXT,
  google_review_url TEXT CHECK (google_review_url IS NULL OR google_review_url LIKE 'https://%'),
  google_maps_url   TEXT CHECK (google_maps_url IS NULL OR google_maps_url LIKE 'https://%'),
  whatsapp_e164     TEXT,
  address           TEXT,
  business_hours    TEXT,
  theme_color       TEXT NOT NULL DEFAULT '#1769c2' CHECK (theme_color GLOB '#[0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f]'),
  created_at        TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at        TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS business_slugs (
  slug        TEXT PRIMARY KEY CHECK (length(slug) BETWEEN 3 AND 80),
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  is_current  INTEGER NOT NULL DEFAULT 1,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  retired_at  TEXT
);

CREATE TABLE IF NOT EXISTS profile_links (
  id              TEXT PRIMARY KEY,
  business_id     TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  link_type       TEXT NOT NULL CHECK (link_type IN ('google_review', 'whatsapp', 'google_maps', 'instagram', 'tiktok', 'facebook', 'website', 'custom')),
  label           TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 60),
  destination_url TEXT NOT NULL CHECK (destination_url LIKE 'https://%'),
  sort_order      INTEGER NOT NULL DEFAULT 0 CHECK (sort_order >= 0),
  is_active       INTEGER NOT NULL DEFAULT 1,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ------------------------------------------------------------
-- Kartu
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS card_batches (
  id              TEXT PRIMARY KEY,
  batch_code      TEXT NOT NULL UNIQUE,
  serial_prefix   TEXT NOT NULL DEFAULT 'KRT',
  starting_number INTEGER NOT NULL CHECK (starting_number > 0),
  quantity        INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 5000),
  status          TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'generated', 'in_production', 'ready', 'closed')),
  created_by      TEXT NOT NULL REFERENCES accounts(user_id),
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS cards (
  id                TEXT PRIMARY KEY,
  serial            TEXT NOT NULL UNIQUE,
  batch_id          TEXT REFERENCES card_batches(id),
  lifecycle_state   TEXT NOT NULL DEFAULT 'admin_stock' CHECK (lifecycle_state IN ('admin_stock', 'reseller_stock', 'sold_unclaimed', 'claimed', 'retired')),
  service_state     TEXT NOT NULL DEFAULT 'enabled' CHECK (service_state IN ('enabled', 'suspended')),
  provisioning_state TEXT NOT NULL DEFAULT 'draft' CHECK (provisioning_state IN ('draft', 'ready')),
  assigned_reseller_id TEXT REFERENCES resellers(id),
  owner_id          TEXT REFERENCES accounts(user_id),
  business_id       TEXT REFERENCES businesses(id),
  destination_mode  TEXT NOT NULL DEFAULT 'direct_google' CHECK (destination_mode IN ('direct_google', 'profile')),
  qr_printed_at     TEXT,
  nfc_written_at    TEXT,
  provisioned_at    TEXT,
  claimed_at        TEXT,
  sold_at           TEXT,
  retired_at        TEXT,
  created_at        TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at        TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS card_tokens (
  id          TEXT PRIMARY KEY,
  card_id     TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('qr', 'nfc')),
  token_hash  TEXT NOT NULL UNIQUE,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  revoked_at  TEXT,
  rotated_by  TEXT REFERENCES accounts(user_id)
);

CREATE TABLE IF NOT EXISTS claim_sessions (
  id          TEXT PRIMARY KEY,
  card_id     TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  token_hash  TEXT NOT NULL UNIQUE,
  expires_at  TEXT NOT NULL,
  consumed_at TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ------------------------------------------------------------
-- Stok & penjualan
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS stock_transfers (
  id              TEXT PRIMARY KEY,
  reseller_id     TEXT NOT NULL REFERENCES resellers(id),
  created_by      TEXT NOT NULL REFERENCES accounts(user_id),
  idempotency_key TEXT NOT NULL,
  note            TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (created_by, idempotency_key)
);

CREATE TABLE IF NOT EXISTS stock_transfer_items (
  transfer_id TEXT NOT NULL REFERENCES stock_transfers(id) ON DELETE RESTRICT,
  card_id     TEXT NOT NULL REFERENCES cards(id) ON DELETE RESTRICT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (transfer_id, card_id)
);

CREATE TABLE IF NOT EXISTS card_sales (
  id              TEXT PRIMARY KEY,
  card_id         TEXT NOT NULL REFERENCES cards(id) ON DELETE RESTRICT,
  reseller_id     TEXT NOT NULL REFERENCES resellers(id),
  marked_by       TEXT NOT NULL REFERENCES accounts(user_id),
  idempotency_key TEXT NOT NULL,
  sold_at         TEXT NOT NULL DEFAULT (datetime('now')),
  reversed_at     TEXT,
  reversed_by     TEXT REFERENCES accounts(user_id),
  reverse_reason  TEXT,
  UNIQUE (marked_by, idempotency_key)
);

CREATE TABLE IF NOT EXISTS card_claims (
  id            TEXT PRIMARY KEY,
  card_id       TEXT NOT NULL REFERENCES cards(id) ON DELETE RESTRICT,
  owner_id      TEXT NOT NULL REFERENCES accounts(user_id),
  business_id   TEXT NOT NULL REFERENCES businesses(id),
  claimed_at    TEXT NOT NULL DEFAULT (datetime('now')),
  released_at   TEXT,
  released_by   TEXT REFERENCES accounts(user_id),
  release_reason TEXT
);

-- ------------------------------------------------------------
-- Telemetri
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS interaction_events (
  id                     INTEGER PRIMARY KEY AUTOINCREMENT,
  occurred_at            TEXT NOT NULL DEFAULT (datetime('now')),
  event_type             TEXT NOT NULL CHECK (event_type IN ('qr_scan', 'nfc_tap', 'profile_view', 'profile_link_click')),
  card_id                TEXT REFERENCES cards(id) ON DELETE SET NULL,
  business_id            TEXT REFERENCES businesses(id) ON DELETE SET NULL,
  profile_link_id        TEXT REFERENCES profile_links(id) ON DELETE SET NULL,
  token_kind             TEXT CHECK (token_kind IS NULL OR token_kind IN ('qr', 'nfc')),
  destination_mode       TEXT CHECK (destination_mode IS NULL OR destination_mode IN ('direct_google', 'profile')),
  anonymous_session_hash TEXT,
  request_id             TEXT,
  user_agent_class       TEXT,
  ip_hash                TEXT,
  is_likely_bot          INTEGER NOT NULL DEFAULT 0,
  metadata               TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS audit_log (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  occurred_at   TEXT NOT NULL DEFAULT (datetime('now')),
  actor_user_id TEXT REFERENCES accounts(user_id),
  actor_role    TEXT,
  action        TEXT NOT NULL,
  entity_type   TEXT NOT NULL,
  entity_id     TEXT NOT NULL,
  request_id    TEXT,
  old_values    TEXT,
  new_values    TEXT,
  metadata      TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS notifications (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
  type        TEXT NOT NULL,
  title       TEXT,
  message     TEXT,
  data        TEXT NOT NULL DEFAULT '{}',
  read        INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ------------------------------------------------------------
-- Autentikasi
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS auth_users (
  id             TEXT PRIMARY KEY,
  email          TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash  TEXT NOT NULL,
  password_salt  TEXT NOT NULL,
  email_confirmed INTEGER NOT NULL DEFAULT 0,
  banned         INTEGER NOT NULL DEFAULT 0,
  user_metadata  TEXT NOT NULL DEFAULT '{}',
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at     TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS auth_sessions (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
  refresh_token TEXT NOT NULL UNIQUE,
  user_agent    TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_email_tokens (
  token      TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL CHECK (kind IN ('signup', 'recovery')),
  expires_at TEXT NOT NULL,
  used_at    TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ------------------------------------------------------------
-- Indeks
-- ------------------------------------------------------------
CREATE INDEX IF NOT EXISTS cards_reseller_state_idx ON cards (assigned_reseller_id, lifecycle_state);
CREATE INDEX IF NOT EXISTS cards_owner_idx ON cards (owner_id);
CREATE INDEX IF NOT EXISTS cards_business_idx ON cards (business_id);
CREATE INDEX IF NOT EXISTS events_card_time_idx ON interaction_events (card_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS events_business_time_idx ON interaction_events (business_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS events_link_time_idx ON interaction_events (profile_link_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS audit_entity_time_idx ON audit_log (entity_type, entity_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS claim_sessions_expiry_idx ON claim_sessions (expires_at) WHERE consumed_at IS NULL;
CREATE INDEX IF NOT EXISTS auth_sessions_user_idx ON auth_sessions (user_id);
CREATE INDEX IF NOT EXISTS notifications_user_idx ON notifications (user_id, read, created_at DESC);

-- ------------------------------------------------------------
-- Trigger updated_at
-- ------------------------------------------------------------
CREATE TRIGGER IF NOT EXISTS accounts_updated_at AFTER UPDATE ON accounts
BEGIN UPDATE accounts SET updated_at = datetime('now') WHERE user_id = NEW.user_id AND NEW.updated_at = OLD.updated_at; END;

CREATE TRIGGER IF NOT EXISTS resellers_updated_at AFTER UPDATE ON resellers
BEGIN UPDATE resellers SET updated_at = datetime('now') WHERE id = NEW.id AND NEW.updated_at = OLD.updated_at; END;

CREATE TRIGGER IF NOT EXISTS businesses_updated_at AFTER UPDATE ON businesses
BEGIN UPDATE businesses SET updated_at = datetime('now') WHERE id = NEW.id AND NEW.updated_at = OLD.updated_at; END;

CREATE TRIGGER IF NOT EXISTS profile_links_updated_at AFTER UPDATE ON profile_links
BEGIN UPDATE profile_links SET updated_at = datetime('now') WHERE id = NEW.id AND NEW.updated_at = OLD.updated_at; END;

CREATE TRIGGER IF NOT EXISTS card_batches_updated_at AFTER UPDATE ON card_batches
BEGIN UPDATE card_batches SET updated_at = datetime('now') WHERE id = NEW.id AND NEW.updated_at = OLD.updated_at; END;

CREATE TRIGGER IF NOT EXISTS cards_updated_at AFTER UPDATE ON cards
BEGIN UPDATE cards SET updated_at = datetime('now') WHERE id = NEW.id AND NEW.updated_at = OLD.updated_at; END;

CREATE TRIGGER IF NOT EXISTS auth_users_updated_at AFTER UPDATE ON auth_users
BEGIN UPDATE auth_users SET updated_at = datetime('now') WHERE id = NEW.id AND NEW.updated_at = OLD.updated_at; END;
