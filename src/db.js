'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = path.join(__dirname, '..', 'data');
const DB_PATH = path.join(DATA_DIR, 'panwell.db');

let dbInstance = null;

function getDb() {
  if (dbInstance) return dbInstance;
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  dbInstance = new DatabaseSync(DB_PATH);
  dbInstance.exec('PRAGMA foreign_keys = ON;');
  dbInstance.exec('PRAGMA journal_mode = WAL;');
  initSchema(dbInstance);
  return dbInstance;
}

function initSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS categories (
      id                 INTEGER PRIMARY KEY AUTOINCREMENT,
      parent_id          INTEGER REFERENCES categories(id) ON DELETE SET NULL,
      name               TEXT NOT NULL,
      slug               TEXT NOT NULL UNIQUE,
      description        TEXT DEFAULT '',
      spec_template_json TEXT NOT NULL DEFAULT '[]',
      sort_order         INTEGER NOT NULL DEFAULT 0,
      created_at         TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS inventory_items (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE RESTRICT,
      name        TEXT NOT NULL,
      item_code   TEXT DEFAULT '',
      unit        TEXT NOT NULL DEFAULT 'pcs',
      supplier    TEXT DEFAULT '',
      location    TEXT DEFAULT '',
      notes       TEXT DEFAULT '',
      created_at  TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS item_variants (
      id                 INTEGER PRIMARY KEY AUTOINCREMENT,
      item_id            INTEGER NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
      sku                TEXT NOT NULL UNIQUE,
      label              TEXT NOT NULL,
      specs_json         TEXT NOT NULL DEFAULT '{}',
      qty_on_hand        REAL NOT NULL DEFAULT 0,
      reorder_threshold  REAL NOT NULL DEFAULT 0,
      unit_cost          REAL NOT NULL DEFAULT 0,
      needs_reorder_flag INTEGER NOT NULL DEFAULT 0,
      ordered_qty        REAL NOT NULL DEFAULT 0,
      ordered_at         TEXT,
      updated_at         TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS stock_movements (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      variant_id    INTEGER NOT NULL REFERENCES item_variants(id) ON DELETE CASCADE,
      movement_type TEXT NOT NULL CHECK (movement_type IN ('IN', 'OUT', 'ADJUST')),
      quantity      REAL NOT NULL,
      reference_no  TEXT DEFAULT '',
      note          TEXT DEFAULT '',
      actor_role    TEXT NOT NULL DEFAULT 'Storekeeper',
      actor_name    TEXT NOT NULL DEFAULT 'Storekeeper',
      created_at    TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS employees (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      name       TEXT NOT NULL,
      role_title TEXT NOT NULL,
      app_role   TEXT NOT NULL DEFAULT 'Supervisor' CHECK (app_role IN ('Owner', 'Supervisor', 'Storekeeper')),
      shift      TEXT NOT NULL DEFAULT 'Day Shift',
      active     INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS work_orders (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      order_no      TEXT NOT NULL UNIQUE,
      customer_name TEXT NOT NULL,
      product_type  TEXT NOT NULL CHECK (product_type IN ('Powerpack', 'Cylinder', 'Manifold', 'Spare/Other')),
      product_spec  TEXT NOT NULL,
      quantity      INTEGER NOT NULL DEFAULT 1,
      due_date      TEXT NOT NULL,
      priority      TEXT NOT NULL DEFAULT 'Normal' CHECK (priority IN ('Normal', 'High', 'Urgent')),
      status        TEXT NOT NULL DEFAULT 'In Progress' CHECK (status IN ('Planned', 'In Progress', 'Delayed', 'Ready to Dispatch', 'Dispatched')),
      qc_notes      TEXT DEFAULT '',
      ready_at      TEXT,
      dispatched_at TEXT,
      dispatch_ref  TEXT DEFAULT '',
      created_at    TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS assembly_requirements (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id   INTEGER NOT NULL REFERENCES work_orders(id) ON DELETE CASCADE,
      variant_id INTEGER NOT NULL REFERENCES item_variants(id) ON DELETE CASCADE,
      qty_needed REAL NOT NULL,
      UNIQUE(order_id, variant_id)
    );

    CREATE TABLE IF NOT EXISTS machines (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      code         TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      group_name   TEXT NOT NULL,
      order_id     INTEGER REFERENCES work_orders(id) ON DELETE SET NULL,
      employee_id  INTEGER REFERENCES employees(id) ON DELETE SET NULL,
      current_task TEXT DEFAULT '',
      progress_pct INTEGER NOT NULL DEFAULT 0 CHECK (progress_pct >= 0 AND progress_pct <= 100),
      status       TEXT NOT NULL DEFAULT 'Idle' CHECK (status IN ('Idle', 'Running', 'Delayed', 'Completed', 'Maintenance')),
      delay_reason TEXT DEFAULT '',
      delay_notes  TEXT DEFAULT '',
      target_date  TEXT,
      updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS progress_logs (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      machine_id    INTEGER NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
      order_id      INTEGER REFERENCES work_orders(id) ON DELETE SET NULL,
      employee_name TEXT DEFAULT '',
      progress_pct  INTEGER NOT NULL,
      status        TEXT NOT NULL,
      delay_reason  TEXT DEFAULT '',
      notes         TEXT DEFAULT '',
      logged_by     TEXT NOT NULL DEFAULT 'Supervisor',
      created_at    TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS users (
      id        INTEGER PRIMARY KEY AUTOINCREMENT,
      username  TEXT NOT NULL UNIQUE COLLATE NOCASE,
      name      TEXT NOT NULL,
      role      TEXT NOT NULL CHECK (role IN ('Owner', 'Supervisor', 'Storekeeper')),
      pass_hash TEXT NOT NULL,
      salt      TEXT NOT NULL,
      active    INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS order_steps (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id   INTEGER NOT NULL REFERENCES work_orders(id) ON DELETE CASCADE,
      seq        INTEGER NOT NULL,
      machine_id INTEGER NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
      est_hours  REAL NOT NULL DEFAULT 0,
      done_pct   INTEGER NOT NULL DEFAULT 0 CHECK (done_pct >= 0 AND done_pct <= 100)
    );

    CREATE INDEX IF NOT EXISTS idx_categories_parent ON categories(parent_id);
    CREATE INDEX IF NOT EXISTS idx_items_category ON inventory_items(category_id);
    CREATE INDEX IF NOT EXISTS idx_variants_item ON item_variants(item_id);
    CREATE INDEX IF NOT EXISTS idx_movements_variant ON stock_movements(variant_id);
    CREATE INDEX IF NOT EXISTS idx_req_variant ON assembly_requirements(variant_id);
    CREATE INDEX IF NOT EXISTS idx_machines_group ON machines(group_name);
    CREATE INDEX IF NOT EXISTS idx_orders_status ON work_orders(status);
  `);

  // Names and order numbers typed on a machine that match no record
  const typedCols = db.prepare('PRAGMA table_info(machines)').all().map(c => c.name);
  for (const col of ['employee_text', 'order_text']) {
    if (!typedCols.includes(col)) db.exec(`ALTER TABLE machines ADD COLUMN ${col} TEXT`);
  }

  // Purchase details for stock received
  const movementCols = db.prepare('PRAGMA table_info(stock_movements)').all().map(c => c.name);
  for (const [col, type] of [['supplier', 'TEXT'], ['rate', 'REAL'], ['received_on', 'TEXT']]) {
    if (!movementCols.includes(col)) db.exec(`ALTER TABLE stock_movements ADD COLUMN ${col} ${type}`);
  }

  // Add piece-count columns to databases created before they existed
  const columns = db.prepare('PRAGMA table_info(machines)').all().map(c => c.name);
  for (const col of ['pieces_done', 'pieces_total']) {
    if (!columns.includes(col)) db.exec(`ALTER TABLE machines ADD COLUMN ${col} INTEGER`);
  }
}

module.exports = { getDb, DB_PATH };
