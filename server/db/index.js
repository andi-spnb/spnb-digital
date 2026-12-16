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

/**
 * Bila folder data tidak bisa ditulisi (misalnya volume /data milik root),
 * SQLite melempar error mentah dan container mati tanpa penjelasan.
 * Di sini errornya diterjemahkan menjadi petunjuk yang bisa langsung
 * ditindaklanjuti dari log Dokploy.
 */
function openDatabase() {
  try {
    const instance = new DatabaseSync(DB_PATH);
    instance.exec('PRAGMA journal_mode = WAL');
    instance.exec('PRAGMA foreign_keys = ON');
    instance.exec('PRAGMA busy_timeout = 5000');
    return instance;
  } catch (err) {
    console.error('');
    console.error(`❌ Database tidak bisa dibuka: ${DB_PATH}`);
    console.error(`   Penyebab : ${err.code || err.name} - ${err.message}`);
    console.error(`   uid      : ${typeof process.getuid === 'function' ? process.getuid() : 'n/a'}`);
    console.error('   Perbaikan: pastikan folder database bisa ditulisi user container.');
    console.error('   Di Docker/Dokploy: volume /data harus dimiliki uid 1000 (user node).');
    console.error('');
    process.exit(1);
  }
}

const db = openDatabase();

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
