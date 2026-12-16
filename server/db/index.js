/**
 * SPNB DIGITAL - Koneksi & helper database (node:sqlite)
 *
 * SQLite disimpan di server/data/spnb.sqlite (dibuat otomatis).
 * Praktik: prepared statement di mana-mana, tidak ada string SQL
 * yang digabung dari input user.
 */

const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');

const DATA_DIR = path.join(__dirname, '..', 'data');
const ROOT_DIR = path.join(__dirname, '..', '..');

/**
 * Path relatif di .env ditafsirkan relatif ke root proyek, bukan cwd,
 * supaya `node server/server.js` dan Docker memberi hasil yang sama.
 */
function resolvePath(value, fallback) {
  if (!value) return fallback;
  return path.isAbsolute(value) ? value : path.join(ROOT_DIR, value);
}

const DB_PATH = resolvePath(process.env.DB_PATH, path.join(DATA_DIR, 'spnb.sqlite'));

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL');
db.exec('PRAGMA foreign_keys = ON');
db.exec('PRAGMA busy_timeout = 5000');

/** Jalankan seluruh skema (idempotent). */
function migrate() {
  const schemaPath = path.join(__dirname, 'schema.sql');
  const schema = fs.readFileSync(schemaPath, 'utf8');
  db.exec(schema);
}

/**
 * Bungkus beberapa operasi dalam satu transaksi.
 * Fungsi fn menerima db; bila melempar error, rollback otomatis.
 */
function transaction(fn) {
  db.exec('BEGIN');
  try {
    const result = fn(db);
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* sudah rollback */ }
    throw err;
  }
}

/** UUID v4 tanpa dependency. */
function uuid() {
  return crypto.randomUUID();
}

/** Waktu sekarang dalam format ISO 8601 UTC (setara timestamptz Postgres). */
function nowIso() {
  return new Date().toISOString();
}

module.exports = { db, migrate, transaction, uuid, nowIso, DB_PATH };
