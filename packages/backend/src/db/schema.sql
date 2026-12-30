-- ============================================================
-- Trindade Massas Operações — Database Schema
-- 20 user tables at schema revision 10. History: the approved schema after the
-- admin-refactor-loading-rules change dropped report_products and report_quantities,
-- whose data report_items carries in selected_products as JSON, and left 15 user tables
-- (the PRD listed 17; the refactor superseded two). Revision 2 added auth_sessions,
-- revision 5 stock_counts, revision 6 massa_launches, revision 7 aero_movements, and
-- revision 10 the ERP vault and its one-use bridge tickets: aero_integration_settings
-- and aero_bridge_tickets.
-- Changing this file needs a matching SCHEMA_VERSION bump in schema-version.ts and an
-- approved migration path: a fresh installation stamps PRAGMA user_version, and an
-- existing database is never migrated, reset, seeded, or stamped by startup.
-- ============================================================

PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

-- ============================================================
-- Roles
-- ============================================================
CREATE TABLE IF NOT EXISTS roles (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT    NOT NULL UNIQUE,  -- 'Administrador' | 'Trabalhador'
  created_at  TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- ============================================================
-- Users
-- ============================================================
CREATE TABLE IF NOT EXISTS users (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  username       TEXT    NOT NULL UNIQUE,
  password_hash  TEXT    NOT NULL,
  display_name   TEXT    NOT NULL,
  role_id        INTEGER NOT NULL REFERENCES roles(id),
  is_active      INTEGER NOT NULL DEFAULT 1,
  security_version INTEGER NOT NULL DEFAULT 1 CHECK (security_version >= 1),
  must_change_password INTEGER NOT NULL DEFAULT 0 CHECK (must_change_password IN (0,1)),
  created_at     TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at     TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- ============================================================
-- Auth Sessions (refresh-token persistence)
-- ============================================================
CREATE TABLE IF NOT EXISTS auth_sessions (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash   TEXT    NOT NULL UNIQUE,   -- sha256 hex of the refresh token; never the raw value
  family_id    TEXT    NOT NULL,          -- rotation family, for reuse detection
  expires_at   TEXT    NOT NULL,
  revoked_at   TEXT,
  replaced_by  TEXT,                      -- token_hash of the successor
  created_at   TEXT    NOT NULL DEFAULT (datetime('now')),
  last_used_at TEXT,
  ip_address   TEXT
);

-- ============================================================
-- Report Categories (dynamic, user-created)
-- ============================================================
CREATE TABLE IF NOT EXISTS report_categories (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  parent_category_id INTEGER REFERENCES report_categories(id),
  name_pt     TEXT    NOT NULL,            -- name in Portuguese
  name_es     TEXT    NOT NULL,            -- name in Spanish
  category_type TEXT    NOT NULL DEFAULT 'check' CHECK(category_type IN ('check','temperature','check_assai','check_normal')),
  sort_order  INTEGER NOT NULL DEFAULT 0,
  is_active   INTEGER NOT NULL DEFAULT 1,
  created_at  TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- ============================================================
-- Report Tasks (items inside a category, e.g. "Pátio organizado")
-- ============================================================
CREATE TABLE IF NOT EXISTS report_tasks (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  category_id   INTEGER NOT NULL REFERENCES report_categories(id),
  name_pt       TEXT    NOT NULL,
  name_es       TEXT    NOT NULL,
  temperature_readings INTEGER NOT NULL DEFAULT 1 CHECK(temperature_readings BETWEEN 1 AND 3),
  is_active     INTEGER NOT NULL DEFAULT 1,
  created_by_user_id INTEGER REFERENCES users(id),
  created_at    TEXT    NOT NULL DEFAULT (datetime('now'))
);


-- ============================================================
-- Report Templates (pre-defined report structures)
-- ============================================================
CREATE TABLE IF NOT EXISTS report_templates (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT    NOT NULL,
  created_at  TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- ============================================================
-- Reports
-- ============================================================
CREATE TABLE IF NOT EXISTS reports (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id         INTEGER REFERENCES users(id),
  user_name_snapshot TEXT,
  turno           TEXT    NOT NULL CHECK(turno IN ('tarde','noite')),
  report_date     TEXT    NOT NULL,          -- YYYY-MM-DD
  notes           TEXT,
  is_editable     INTEGER NOT NULL DEFAULT 1,
  is_active      INTEGER NOT NULL DEFAULT 1,
  created_at      TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- ============================================================
-- Report Items (checklist / list selections)
-- ============================================================
CREATE TABLE IF NOT EXISTS report_items (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  report_id INTEGER NOT NULL REFERENCES reports(id),
  task_id   INTEGER NOT NULL REFERENCES report_tasks(id),
  checked   INTEGER NOT NULL DEFAULT 0,
  selected_products TEXT,                      -- JSON array of selected product names for check_assai/check_normal
  UNIQUE(report_id, task_id)
);

-- ============================================================
-- Report Temperatures
-- ============================================================
CREATE TABLE IF NOT EXISTS report_temperatures (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  report_id   INTEGER NOT NULL REFERENCES reports(id),
  location    TEXT    NOT NULL,              -- e.g. "Câmara Principal"
  reading_index INTEGER NOT NULL DEFAULT 1 CHECK(reading_index BETWEEN 1 AND 3),
  value       REAL    NOT NULL,              -- e.g. -18.0
  created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
  UNIQUE(report_id, location, reading_index)
);

-- ============================================================

-- ============================================================
-- Report Photos
-- ============================================================
-- Revision 12 widens the `mime_type` CHECK: an iPhone camera hands the browser a HEIC, and refusing it at the
-- database level made the Reports screen unable to store a photo it had already accepted. SQLite cannot alter a
-- CHECK in place, so an existing database gets this shape from the revision-12 rebuild in `migrations.ts`; a fresh
-- one is created this way and never needs it.
CREATE TABLE IF NOT EXISTS report_photos (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  report_id   INTEGER NOT NULL REFERENCES reports(id),
  file_path    TEXT    NOT NULL,
  file_size    INTEGER NOT NULL,             -- bytes, max 5MB
  mime_type    TEXT    NOT NULL CHECK(mime_type IN ('image/jpeg','image/png','image/webp','image/heic','image/heif')),
  public_token TEXT    UNIQUE,
  created_at   TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- ============================================================
-- Drivers (Fleteros — external freelancers)
-- ============================================================
CREATE TABLE IF NOT EXISTS drivers (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT    NOT NULL,
  license_plate TEXT,                        -- optional for fleteros
  phone       TEXT,                        -- optional fletero number for the 1-on-1 WhatsApp dispatch
  driver_type TEXT    NOT NULL DEFAULT 'fletero' CHECK(driver_type IN ('casa', 'fletero')),
  is_active   INTEGER NOT NULL DEFAULT 1,
  created_by_user_id INTEGER REFERENCES users(id),
  created_at  TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- ============================================================
-- Vehicles (Casa — company-owned)
-- ============================================================
CREATE TABLE IF NOT EXISTS vehicles (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  description     TEXT    NOT NULL,
  license_plate   TEXT    NOT NULL,          -- mandatory for company vehicles
  is_active       INTEGER NOT NULL DEFAULT 1,
  created_at      TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- ============================================================
-- Loading Schedules
-- ============================================================
CREATE TABLE IF NOT EXISTS loading_schedules (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  schedule_date TEXT   NOT NULL,             -- YYYY-MM-DD
  time_slot   TEXT    NOT NULL,              -- '04:00', '04:30', etc.
  driver_id   INTEGER REFERENCES drivers(id),
  vehicle_id  INTEGER REFERENCES vehicles(id),
  driver_type TEXT    NOT NULL CHECK(driver_type IN ('fletero','casa')),
  user_id     INTEGER REFERENCES users(id),
  is_active   INTEGER NOT NULL DEFAULT 1,
  created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- ============================================================
-- Audit Log
-- ============================================================
CREATE TABLE IF NOT EXISTS audit_logs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER REFERENCES users(id),
  action      TEXT    NOT NULL,              -- 'login','create','edit','delete'
  entity_type TEXT    NOT NULL,              -- 'report','schedule','user',etc.
  entity_id   INTEGER,
  ip_address  TEXT,
  details     TEXT,                          -- JSON payload for context
  created_at  TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- ============================================================
-- App Settings
-- ============================================================
CREATE TABLE IF NOT EXISTS settings (
  key         TEXT    PRIMARY KEY,
  value       TEXT    NOT NULL,
  updated_at  TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- ============================================================
-- Indexes
-- ============================================================
CREATE INDEX IF NOT EXISTS idx_reports_date     ON reports(report_date);
CREATE INDEX IF NOT EXISTS idx_reports_user     ON reports(user_id);
CREATE INDEX IF NOT EXISTS idx_reports_turno    ON reports(turno);
-- Revision 22: one active report per plant day and shift. Inactive history may repeat the slot.
CREATE UNIQUE INDEX IF NOT EXISTS uq_reports_active_date_turno ON reports(report_date, turno) WHERE is_active = 1;
CREATE INDEX IF NOT EXISTS idx_audit_user       ON audit_logs(user_id);
CREATE INDEX IF NOT EXISTS idx_audit_created    ON audit_logs(created_at);
CREATE INDEX IF NOT EXISTS idx_schedules_date   ON loading_schedules(schedule_date);
CREATE UNIQUE INDEX IF NOT EXISTS idx_schedule_slot ON loading_schedules(schedule_date, time_slot, driver_id);
CREATE INDEX IF NOT EXISTS idx_report_items_report_id ON report_items(report_id);
CREATE INDEX IF NOT EXISTS idx_report_temperatures_report_id ON report_temperatures(report_id);
CREATE INDEX IF NOT EXISTS idx_report_photos_report_id ON report_photos(report_id);
CREATE INDEX IF NOT EXISTS idx_report_categories_parent ON report_categories(parent_category_id);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_user_id   ON auth_sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_family_id ON auth_sessions(family_id);

-- Revision 5: the daily count of boxes per product. Additive by design: creating this table rewrites
-- nothing, and a row keeps the name and the boxes-per-box of the moment it was counted, so a change to
-- the catalogue in code cannot rewrite what an old count said.
CREATE TABLE IF NOT EXISTS stock_counts (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  count_date      TEXT NOT NULL,
  category        TEXT NOT NULL,
  product_code    TEXT NOT NULL,
  product_name    TEXT NOT NULL,
  units_per_box   INTEGER NOT NULL,
  boxes_total     INTEGER NOT NULL DEFAULT 0,
  units_total     INTEGER NOT NULL DEFAULT 0,
  entries_log     TEXT NOT NULL DEFAULT '[]',
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  user_id         INTEGER REFERENCES users(id),
  UNIQUE(count_date, product_code)
);

-- Revision 6: the daily launches of massa boxes per product and user.
CREATE TABLE IF NOT EXISTS massa_launches (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  launch_date     TEXT NOT NULL,
  product_code    TEXT NOT NULL,
  boxes           INTEGER NOT NULL,
  user_id         INTEGER REFERENCES users(id),
  user_name_snapshot TEXT,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  -- Revision 9: the ERP seat this launch was imported from. NULL for a launch typed by hand.
  ent_lan         INTEGER DEFAULT NULL
);
CREATE INDEX IF NOT EXISTS idx_massa_launches_date ON massa_launches(launch_date);

-- Revision 15: la palabra del operario sobre la tablet, compartida entre dispositivos. Antes vivía en cada
-- teléfono y en el navegador, así que nadie veía el ack del otro cliente.
-- El despacho de un lanzamiento al ERP se reclama una vez: dos cuentas autorizadas ya no pueden acuñar dos
-- tickets para la misma fila. El reclamo vence, para que un envío que nunca vuelve no la bloquee.
CREATE TABLE IF NOT EXISTS massa_launch_dispatches (
  launch_id       INTEGER PRIMARY KEY REFERENCES massa_launches(id) ON DELETE CASCADE,
  user_id         INTEGER NOT NULL REFERENCES users(id),
  claimed_at      TEXT NOT NULL,
  expires_at      TEXT NOT NULL,
  attempt_id      TEXT
);
CREATE INDEX IF NOT EXISTS idx_massa_launch_dispatches_expires ON massa_launch_dispatches(expires_at);

-- Revision 17: one re-send of a baixa to the ERP at a time. Same rule as the launch claim above: the claim is
-- what stops a second client from writing the same exit while the first one is still on its way.
CREATE TABLE IF NOT EXISTS salida_movement_dispatches (
  movement_id     INTEGER PRIMARY KEY REFERENCES salida_movements(id) ON DELETE CASCADE,
  user_id         INTEGER NOT NULL REFERENCES users(id),
  claimed_at      TEXT NOT NULL,
  expires_at      TEXT NOT NULL,
  attempt_id      TEXT,
  item_ids        TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX IF NOT EXISTS idx_salida_movement_dispatches_expires ON salida_movement_dispatches(expires_at);
-- One launch per seat, many launches without one: the same seat imported twice is a duplicate.
CREATE UNIQUE INDEX IF NOT EXISTS uq_massa_launches_ent_lan
  ON massa_launches(ent_lan) WHERE ent_lan IS NOT NULL;

-- Revision 7: the company ERP's movement seats, mirrored so the plant reads one snapshot.
-- The ERP is the authority for ENT_LAN; this table never edits it, only copies what the bridge brought.
-- Revision 8 rekeys it: a purchase document is one ENT_LAN with one line per product, so the seat alone
-- is not unique and the product completes the key.
CREATE TABLE IF NOT EXISTS aero_movements (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  movement_date   TEXT NOT NULL,
  ent_lan         INTEGER NOT NULL,
  product_code    TEXT NOT NULL,
  product_desc    TEXT NOT NULL,
  quantity        REAL NOT NULL,
  entry_date      TEXT NOT NULL,
  operator_name   TEXT NOT NULL,
  movement_type   TEXT NOT NULL CHECK (movement_type IN ('E', 'S')),
  synced_at       TEXT NOT NULL,
  first_snapshot_id INTEGER REFERENCES aero_movement_snapshots(id) ON DELETE SET NULL,
  last_snapshot_id  INTEGER REFERENCES aero_movement_snapshots(id) ON DELETE SET NULL,
  UNIQUE(movement_date, ent_lan, product_code)
);
CREATE INDEX IF NOT EXISTS idx_aero_movements_date ON aero_movements(movement_date);
CREATE INDEX IF NOT EXISTS idx_aero_movements_last_snapshot ON aero_movements(last_snapshot_id);

-- Revision 20: procedencia verificable del espejo. Legacy queda first/last NULL.
CREATE TABLE IF NOT EXISTS aero_movement_snapshots (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  source_kind   TEXT NOT NULL CHECK (source_kind IN ('bridge_ticket','android_read_attempt')),
  attempt_id    TEXT NOT NULL UNIQUE,
  user_id       INTEGER REFERENCES users(id),
  ticket_id     INTEGER REFERENCES aero_bridge_tickets(id) ON DELETE SET NULL,
  movement_date TEXT NOT NULL,
  sides         TEXT NOT NULL,
  saved_count   INTEGER NOT NULL,
  skipped_count INTEGER NOT NULL,
  raw_hash      TEXT,
  created_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_aero_movement_snapshots_date ON aero_movement_snapshots(movement_date);

-- Revision 25: identidad y motivo de cada asiento que el parser descarta del espejo.
CREATE TABLE IF NOT EXISTS aero_movement_skipped_seats (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  snapshot_id   INTEGER NOT NULL REFERENCES aero_movement_snapshots(id) ON DELETE CASCADE,
  side          TEXT CHECK (side IN ('E','S')),
  reason        TEXT NOT NULL,
  ent_lan       INTEGER,
  product_code  TEXT,
  product_desc  TEXT,
  quantity      REAL,
  entry_date    TEXT,
  operator_name TEXT,
  movement_type TEXT,
  created_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_aero_movement_skipped_seats_snapshot ON aero_movement_skipped_seats(snapshot_id);

CREATE TABLE IF NOT EXISTS aero_movement_read_attempts (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  attempt_id    TEXT NOT NULL UNIQUE,
  user_id       INTEGER NOT NULL REFERENCES users(id),
  movement_date TEXT NOT NULL,
  sides         TEXT NOT NULL,
  expires_at    TEXT NOT NULL,
  used_at       TEXT,
  snapshot_id   INTEGER REFERENCES aero_movement_snapshots(id) ON DELETE SET NULL,
  raw_hash      TEXT,
  created_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_aero_movement_read_attempts_expires ON aero_movement_read_attempts(expires_at);

-- Revision 10: the ERP vault and the one-use tickets the iOS shortcut redeems for the envelope.
-- The vault keeps the erp password encrypted (AES-256-GCM): ciphertext, iv and tag live here, the key
-- lives in the environment and never in the database. One row per owner, because the secret is the
-- plant's and not each session's, so a new tab or another device of the same owner reads the same row
-- instead of asking for the password again.
CREATE TABLE IF NOT EXISTS aero_integration_settings (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id             INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  ws_url              TEXT    NOT NULL,
  erp_username        TEXT    NOT NULL,
  password_ciphertext TEXT    NOT NULL,
  password_iv         TEXT    NOT NULL,
  password_tag        TEXT    NOT NULL,
  key_version         INTEGER NOT NULL DEFAULT 1,
  vault_version       INTEGER NOT NULL DEFAULT 1 CHECK (vault_version >= 1),
  created_at          TEXT    NOT NULL,
  updated_at          TEXT    NOT NULL
);

-- A bridge ticket is a bearer credential with one use and 120 s of life: the page hands the shortcut
-- the token, the shortcut redeems it for an envelope already built here. Only the sha256 of the token
-- is stored, so reading this table does not let anyone redeem a ticket. `body` and `bodies` hold JSON
-- the server serialized, never payloads the shortcut has to rebuild, and both timestamps are ISO UTC,
-- a format whose text order matches time order.
CREATE TABLE IF NOT EXISTS aero_bridge_tickets (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  token_hash   TEXT    NOT NULL UNIQUE,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  action       TEXT    NOT NULL CHECK (action IN ('entrada','entrada_lote','saida','movimentos','test')),
  endpoint     TEXT    NOT NULL,
  body         TEXT    NOT NULL,
  bodies       TEXT,
  callback_url TEXT    NOT NULL,
  expires_at   TEXT    NOT NULL,
  used_at      TEXT,
  created_at   TEXT    NOT NULL,
  result       TEXT NULL,
  result_at    TEXT NULL,
  attempt_id   TEXT,
  vault_version INTEGER,
  movement_date TEXT,
  movement_sides TEXT,
  launch_groups TEXT,
  movement_id  INTEGER,
  item_ids     TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_aero_bridge_tickets_attempt ON aero_bridge_tickets(attempt_id) WHERE attempt_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_aero_bridge_tickets_user ON aero_bridge_tickets(user_id);
CREATE INDEX IF NOT EXISTS idx_aero_bridge_tickets_expires ON aero_bridge_tickets(expires_at);

-- Revision 11: the salida (baixa) module — insumos, embalagens and bobinas leaving the plant.
-- One movement per launch, its items in the order the operator typed them, and up to three optional
-- photos. The catalog is fixed and lives in code, so the item keeps the product's name and block as they
-- were launched: renaming a product later must not rewrite history. `salida_photos` is the only place a
-- photo path is stored, and it keeps the same authenticated-read/public-token split as `report_photos`.
CREATE TABLE IF NOT EXISTS salida_movements (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  movement_date TEXT    NOT NULL,
  user_id       INTEGER REFERENCES users(id),
  user_name_snapshot TEXT,
  created_at    TEXT    NOT NULL,
  erp_status    TEXT NULL,
  erp_message   TEXT NULL,
  erp_sent_at   TEXT NULL
);
CREATE INDEX IF NOT EXISTS idx_salida_movements_date ON salida_movements(movement_date);

CREATE TABLE IF NOT EXISTS salida_movement_items (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  movement_id  INTEGER NOT NULL REFERENCES salida_movements(id) ON DELETE CASCADE,
  product_code TEXT    NOT NULL,
  product_name TEXT    NOT NULL,
  block        TEXT    NOT NULL CHECK (block IN ('embalagens', 'bobinas', 'materia-prima')),
  quantity     INTEGER NOT NULL CHECK (quantity > 0),
  position     INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_salida_movement_items_movement ON salida_movement_items(movement_id);

CREATE TABLE IF NOT EXISTS salida_photos (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  movement_id  INTEGER NOT NULL REFERENCES salida_movements(id) ON DELETE CASCADE,
  file_path    TEXT    NOT NULL,
  file_size    INTEGER NOT NULL,
  mime_type    TEXT    NOT NULL,
  public_token TEXT,
  created_at   TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_salida_photos_movement ON salida_photos(movement_id);


-- Revision 21: idempotencia de servidor de las creaciones críticas (Fase 3). Una fila por
-- intención ya creada: clave del cliente, hash del payload y respuesta de éxito guardada,
-- para que el reintento con la misma Idempotency-Key la repita sin duplicar el registro.
-- Retención de 7 días (expires_at); la limpieza vive en idempotency.service.ts.
CREATE TABLE IF NOT EXISTS idempotency_keys (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id         INTEGER NOT NULL REFERENCES users(id),
  action          TEXT    NOT NULL,
  idempotency_key TEXT    NOT NULL,
  payload_hash    TEXT    NOT NULL,
  response_status INTEGER NOT NULL,
  response_body   TEXT    NOT NULL,
  created_at      TEXT    NOT NULL,
  expires_at      TEXT    NOT NULL,
  UNIQUE(user_id, action, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_idempotency_keys_expires ON idempotency_keys(expires_at);

-- Revision 23: unidades de despacho ERP durables (anti-duplicado por timeout).
-- Una fila por cuerpo ERP (grupo de Masas o item de Salida) con la identidad
-- exacta del asiento que pudo grabarse y su desenlace: armada al emitir el
-- ticket, incierta al canjearlo o al reclamar desde Android, y resuelta solo
-- por un resultado cierto o por una lectura posterior que concilia o verifica
-- la ausencia. Sobrevive al vencimiento del claim y a la purga del ticket.
CREATE TABLE IF NOT EXISTS aero_dispatch_units (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  attempt_id           TEXT    NOT NULL,
  unit_index           INTEGER NOT NULL,
  kind                 TEXT    NOT NULL CHECK(kind IN ('massas','salida')),
  source               TEXT    NOT NULL CHECK(source IN ('bridge_ticket','android_claim','backfill')),
  user_id              INTEGER REFERENCES users(id),
  movement_date        TEXT    NOT NULL,
  side                 TEXT    NOT NULL CHECK(side IN ('E','S')),
  launch_ids           TEXT    NOT NULL DEFAULT '[]',
  movement_id          INTEGER REFERENCES salida_movements(id) ON DELETE CASCADE,
  item_ids             TEXT    NOT NULL DEFAULT '[]',
  product_code         TEXT    NOT NULL,
  quantity             REAL    NOT NULL,
  operator_names       TEXT    NOT NULL DEFAULT '[]',
  status               TEXT    NOT NULL CHECK(status IN ('armed','uncertain','confirmed','failed','reconciled','verified_absent')),
  armed_at             TEXT    NOT NULL,
  uncertain_since      TEXT,
  resolved_at          TEXT,
  resolved_snapshot_id INTEGER REFERENCES aero_movement_snapshots(id) ON DELETE SET NULL,
  resolved_ent_lan     INTEGER,
  read_attempt_id      TEXT,
  created_at           TEXT    NOT NULL,
  updated_at           TEXT    NOT NULL,
  UNIQUE(attempt_id, unit_index)
);
CREATE INDEX IF NOT EXISTS idx_aero_dispatch_units_status_date_side ON aero_dispatch_units(status, movement_date, side);
CREATE INDEX IF NOT EXISTS idx_aero_dispatch_units_movement ON aero_dispatch_units(movement_id);
CREATE INDEX IF NOT EXISTS idx_aero_dispatch_units_attempt ON aero_dispatch_units(attempt_id);

-- Revision 24: el buzón de avisos por usuario (notificaciones MVP, Vía 1). Una fila por aviso
-- generado desde las unidades de despacho y el estado de la cuenta; `source_key` UNIQUE es la
-- clave determinista de deduplicación del barrido que los genera (intento+tipo, usuario+día).
CREATE TABLE IF NOT EXISTS user_notifications (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id      INTEGER NOT NULL REFERENCES users(id),
  type         TEXT    NOT NULL,
  severity     TEXT    NOT NULL CHECK(severity IN ('alert','silent','center')),
  title        TEXT    NOT NULL,
  body         TEXT    NOT NULL,
  payload_json TEXT,
  source_key   TEXT    NOT NULL UNIQUE,
  created_at   TEXT    NOT NULL,
  read_at      TEXT
);
CREATE INDEX IF NOT EXISTS idx_user_notifications_user_id_id ON user_notifications(user_id, id);
CREATE INDEX IF NOT EXISTS idx_user_notifications_user_read ON user_notifications(user_id, read_at);

-- Revision 27: the ERP stock-balance mirror. The movements mirror holds the day's ENT_LAN seats
-- but never the balance; the ERP keeps it in SALDOESTOQUE as EST_QUA − EST_OUT. A reading lands
-- as one snapshot header (when the ERP was read, where it came from, the hash of its raw payload)
-- plus its balance rows and, when the reading carries them, the products' production lots.
CREATE TABLE IF NOT EXISTS aero_stock_snapshots (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  source       TEXT NOT NULL CHECK (source IN ('seed_capture', 'in_situ_agent')),
  raw_hash     TEXT,
  captured_at  TEXT NOT NULL,
  synced_at    TEXT NOT NULL,
  balance_rows INTEGER NOT NULL DEFAULT 0,
  lot_rows     INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS aero_stock_balances (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  snapshot_id  INTEGER NOT NULL REFERENCES aero_stock_snapshots(id) ON DELETE CASCADE,
  product_code TEXT NOT NULL,
  product_name TEXT NOT NULL,
  unit         TEXT,
  est_qua      REAL,
  est_out      REAL,
  saldo        REAL NOT NULL,
  avg_cost     REAL,
  valued_total REAL,
  UNIQUE(snapshot_id, product_code)
);
CREATE INDEX IF NOT EXISTS idx_aero_stock_balances_snapshot ON aero_stock_balances(snapshot_id);
CREATE TABLE IF NOT EXISTS aero_stock_lots (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  snapshot_id  INTEGER NOT NULL REFERENCES aero_stock_snapshots(id) ON DELETE CASCADE,
  product_code TEXT NOT NULL,
  lot_code     TEXT NOT NULL,
  lot_type     TEXT,
  quantity     REAL,
  balance      REAL,
  made_on      TEXT,
  expires_on   TEXT
);
CREATE INDEX IF NOT EXISTS idx_aero_stock_lots_snapshot_product ON aero_stock_lots(snapshot_id, product_code);

-- Revision 28: the machine credential of the stock-balance ingest. One row per service token;
-- only the SHA-256 hash of the token lives here, with its single scope and its revocation.
CREATE TABLE IF NOT EXISTS aero_service_tokens (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  name         TEXT NOT NULL UNIQUE,
  token_hash   TEXT NOT NULL UNIQUE,
  scope        TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at   TEXT
);
