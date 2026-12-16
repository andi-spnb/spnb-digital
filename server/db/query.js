/**
 * SPNB DIGITAL - Query engine bergaya PostgREST
 *
 * Menerjemahkan operasi builder supabase-js (from/select/eq/order/...)
 * menjadi SQL SQLite, lalu menegakkan aturan akses setara RLS Postgres.
 *
 * Prinsip keamanan:
 * - Semua nilai masuk lewat prepared statement (tidak ada string SQL
 *   yang digabung dari input user).
 * - Nama tabel divalidasi terhadap daftar putih.
 * - Nama kolom divalidasi terhadap skema tabel yang sebenarnya.
 * - Aturan akses ditegakkan di `applyAccessScope()`; klien tetap
 *   memakai policy yang sama seperti versi Supabase.
 */

const { db } = require('./index');
const { findRelation } = require('./relations');

// Tabel yang boleh diakses lewat API data (setara schema public).
const ALLOWED_TABLES = new Set([
  'accounts', 'account_roles', 'resellers', 'reseller_members',
  'businesses', 'business_slugs', 'profile_links',
  'card_batches', 'cards', 'card_tokens',
  'stock_transfers', 'stock_transfer_items', 'card_sales', 'card_claims',
  'interaction_events', 'audit_log', 'notifications',
]);

// Cache daftar kolom per tabel (dibaca dari PRAGMA).
const columnCache = new Map();

function columnsOf(table) {
  if (columnCache.has(table)) return columnCache.get(table);
  const rows = db.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all();
  const set = new Set(rows.map(r => r.name));
  columnCache.set(table, set);
  return set;
}

function quoteIdent(name) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    throw new HttpError(400, 'INVALID_IDENTIFIER', `Nama tidak valid: ${name}`);
  }
  return `"${name}"`;
}

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function assertTable(table) {
  if (!ALLOWED_TABLES.has(table)) {
    throw new HttpError(404, 'NOT_FOUND', `Tabel tidak dikenal: ${table}`);
  }
  return table;
}

function assertColumn(table, column) {
  const cols = columnsOf(table);
  if (!cols.has(column)) {
    throw new HttpError(400, 'INVALID_COLUMN', `Kolom "${column}" tidak ada di tabel ${table}`);
  }
  return column;
}

// ------------------------------------------------------------
// Parsing select expression
// ------------------------------------------------------------

/**
 * Parse `*, businesses(name), business_slugs(slug, is_current)`
 * menjadi struktur:
 *   { columns: ['*'], relations: [{ table, columns, alias }] }
 */
function parseSelect(selectStr) {
  const input = String(selectStr || '*').trim();
  const columns = [];
  const relations = [];

  let depth = 0;
  let buf = '';
  const parts = [];
  for (const ch of input) {
    if (ch === '(') depth += 1;
    if (ch === ')') depth -= 1;
    if (ch === ',' && depth === 0) {
      parts.push(buf);
      buf = '';
    } else {
      buf += ch;
    }
  }
  if (buf.trim()) parts.push(buf);

  for (const raw of parts) {
    const part = raw.trim();
    if (!part) continue;

    const m = part.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*(?::\s*([A-Za-z_][A-Za-z0-9_]*))?\s*\(([\s\S]*)\)$/);
    if (m) {
      relations.push({
        table: m[1],
        alias: m[2] || m[1],
        columns: m[3].trim(),
      });
      continue;
    }
    columns.push(part);
  }

  return { columns, relations };
}

// ------------------------------------------------------------
// Klien query
// ------------------------------------------------------------

class Query {
  constructor(table, ctx) {
    this.table = assertTable(table);
    this.ctx = ctx; // { userId, roles, isAdmin, isAuthenticated }
    this.op = 'select';
    this.selectStr = '*';
    this.payload = null;
    this.filters = [];
    this.orders = [];
    this.limitCount = null;
    this.offsetCount = 0;
    this.headOnly = false;
    this.wantCount = false;
    this.singleMode = null; // 'single' | 'maybeSingle'
  }

  select(str = '*') {
    this.selectStr = str;
    if (this.op === 'select') this.op = 'select';
    return this;
  }

  insert(payload) {
    this.op = 'insert';
    this.payload = Array.isArray(payload) ? payload : [payload];
    return this;
  }

  update(payload) {
    this.op = 'update';
    this.payload = payload;
    return this;
  }

  delete() {
    this.op = 'delete';
    return this;
  }

  upsert(payload) {
    this.op = 'upsert';
    this.payload = Array.isArray(payload) ? payload : [payload];
    return this;
  }

  // Filter
  eq(col, val) { return this._filter(col, '=', val); }
  neq(col, val) { return this._filter(col, '<>', val); }
  gt(col, val) { return this._filter(col, '>', val); }
  gte(col, val) { return this._filter(col, '>=', val); }
  lt(col, val) { return this._filter(col, '<', val); }
  lte(col, val) { return this._filter(col, '<=', val); }
  like(col, val) { return this._filter(col, 'LIKE', val); }
  ilike(col, val) { return this._filter(col, 'LIKE', val); }
  is(col, val) { return this._filter(col, val === null ? 'IS' : 'IS', val); }

  in(col, values) {
    assertColumn(this.table, col);
    this.filters.push({ sql: `${quoteIdent(col)} IN (${values.map(() => '?').join(', ') || 'NULL'})`, args: values.length ? values : [] });
    return this;
  }

  /** or(`id.eq.X,serial.eq.X`) -> (a = ? OR b = ?) */
  or(expr) {
    const clauses = [];
    const args = [];
    for (const chunk of String(expr).split(',')) {
      const m = chunk.trim().match(/^([A-Za-z_][A-Za-z0-9_]*)\.([a-z]+)\.(.+)$/);
      if (!m) continue;
      const [, col, op, val] = m;
      assertColumn(this.table, col);
      const mapped = mapOperator(op);
      clauses.push(`${quoteIdent(col)} ${mapped} ?`);
      args.push(coerceValue(val));
    }
    if (clauses.length) {
      this.filters.push({ sql: `(${clauses.join(' OR ')})`, args });
    }
    return this;
  }

  match(obj) {
    for (const [k, v] of Object.entries(obj || {})) this.eq(k, v);
    return this;
  }

  filter(col, op, val) {
    assertColumn(this.table, col);
    this.filters.push({ sql: `${quoteIdent(col)} ${mapOperator(op)} ?`, args: [coerceValue(val)] });
    return this;
  }

  order(col, opts = {}) {
    assertColumn(this.table, col);
    const dir = (opts.ascending === false) ? 'DESC' : 'ASC';
    this.orders.push(`${quoteIdent(col)} ${dir}`);
    return this;
  }

  limit(n) {
    this.limitCount = Number(n);
    return this;
  }

  range(from, to) {
    this.limitCount = Number(to) - Number(from) + 1;
    this.offsetCount = Number(from);
    return this;
  }

  single() { this.singleMode = 'single'; return this; }
  maybeSingle() { this.singleMode = 'maybeSingle'; return this; }

  _filter(col, op, val) {
    assertColumn(this.table, col);
    if (val === null) {
      this.filters.push({ sql: `${quoteIdent(col)} IS ${op === '<>' ? 'NOT ' : ''}NULL`, args: [] });
      return this;
    }
    this.filters.push({ sql: `${quoteIdent(col)} ${op} ?`, args: [coerceValue(val)] });
    return this;
  }

  // ----------------------------------------------------------
  // Eksekusi
  // ----------------------------------------------------------

  async execute() {
    try {
      switch (this.op) {
        case 'select': return this._execSelect();
        case 'insert': return this._execInsert();
        case 'upsert': return this._execInsert(true);
        case 'update': return this._execUpdate();
        case 'delete': return this._execDelete();
        default: throw new HttpError(400, 'BAD_OPERATION', 'Operasi tidak dikenal');
      }
    } catch (err) {
      if (err instanceof HttpError) {
        return { data: null, error: { message: err.message, code: err.code, status: err.status } };
      }
      return { data: null, error: { message: err.message, code: 'INTERNAL', status: 500 } };
    }
  }

  _whereClause(extra = []) {
    const all = [...this.filters, ...extra];
    if (!all.length) return { sql: '', args: [] };
    return {
      sql: ' WHERE ' + all.map(f => f.sql).join(' AND '),
      args: all.flatMap(f => f.args),
    };
  }

  /** Terapkan batasan akses setara RLS pada baris hasil select. */
  _accessFilter() {
    return accessFilterFor(this.table, this.ctx);
  }

  _execSelect() {
    const access = this._accessFilter();
    const where = this._whereClause(access ? [access] : []);

    let sql = `SELECT * FROM ${quoteIdent(this.table)}${where.sql}`;
    if (this.orders.length) sql += ` ORDER BY ${this.orders.join(', ')}`;
    if (this.limitCount != null) sql += ` LIMIT ${this.limitCount}`;
    if (this.offsetCount) sql += ` OFFSET ${this.offsetCount}`;

    let rows = db.prepare(sql).all(...where.args);

    // Proyeksi kolom + relasi bertingkat
    const parsed = parseSelect(this.selectStr);
    rows = rows.map(row => this._projectRow(row, parsed));

    // Terapkan access filter juga untuk relasi (agar tidak bocor)
    if (this.singleMode) {
      if (rows.length === 0) {
        if (this.singleMode === 'single') {
          return { data: null, error: { message: 'JSON object requested, multiple (or no) rows returned', code: 'PGRST116', status: 406 } };
        }
        return { data: null, error: null };
      }
      if (rows.length > 1 && this.singleMode === 'single') {
        return { data: null, error: { message: 'JSON object requested, multiple (or no) rows returned', code: 'PGRST116', status: 406 } };
      }
      return { data: rows[0], error: null };
    }

    return { data: rows, error: null };
  }

  _projectRow(row, parsed) {
    const out = {};

    if (parsed.columns.includes('*') || parsed.columns.length === 0) {
      Object.assign(out, row);
    } else {
      for (const col of parsed.columns) {
        if (col === '*') { Object.assign(out, row); continue; }
        const name = col.trim();
        if (!name) continue;
        out[name] = row[name] ?? null;
      }
    }

    for (const rel of parsed.relations) {
      out[rel.alias] = this._fetchRelation(row, rel, parsed.columns);
    }

    return out;
  }

  _fetchRelation(parentRow, rel, parentColumns) {
    const def = findRelation(this.table, rel.table);
    if (!def) return def?.many ? [] : null;

    const parentValue = parentRow[def.parentKey];
    if (parentValue === null || parentValue === undefined) {
      return def.many ? [] : null;
    }

    try {
      assertTable(def.child);
      assertColumn(def.child, def.childKey);
    } catch {
      return def.many ? [] : null;
    }

    // Aturan akses untuk tabel anak juga berlaku
    const access = accessFilterFor(def.child, this.ctx);
    const filters = [{ sql: `${quoteIdent(def.childKey)} = ?`, args: [parentValue] }];
    if (access) filters.push(access);

    const whereSql = ' WHERE ' + filters.map(f => f.sql).join(' AND ');
    const args = filters.flatMap(f => f.args);

    const subParsed = parseSelect(rel.columns || '*');
    const hasNested = subParsed.relations.length > 0;

    // Proyeksi kolom anak
    const childCols = [...columnsOf(def.child)];
    let selectList = childCols.map(quoteIdent).join(', ');
    if (!subParsed.columns.includes('*') && subParsed.columns.length) {
      const wanted = subParsed.columns.filter(c => childCols.includes(c));
      if (wanted.length) selectList = wanted.map(quoteIdent).join(', ');
    }

    const rows = db.prepare(
      `SELECT ${selectList} FROM ${quoteIdent(def.child)}${whereSql}`
    ).all(...args);

    const projected = rows.map(r => {
      const o = { ...r };
      for (const nested of subParsed.relations) {
        o[nested.alias] = this._fetchRelationFor(def.child, r, nested);
      }
      return o;
    });

    if (def.many) return projected;
    if (!hasNested && !subParsed.columns.includes('*') && subParsed.columns.length === 0) return projected[0] ?? null;
    return projected[0] ?? null;
  }

  _fetchRelationFor(childTable, parentRow, rel) {
    const def = findRelation(childTable, rel.table);
    if (!def) return null;
    const parentValue = parentRow[def.parentKey];
    if (parentValue === null || parentValue === undefined) return def.many ? [] : null;

    const access = accessFilterFor(def.child, this.ctx);
    const filters = [{ sql: `${quoteIdent(def.childKey)} = ?`, args: [parentValue] }];
    if (access) filters.push(access);
    const whereSql = ' WHERE ' + filters.map(f => f.sql).join(' AND ');
    const args = filters.flatMap(f => f.args);

    const childCols = [...columnsOf(def.child)];
    let selectList = childCols.map(quoteIdent).join(', ');
    const subParsed = parseSelect(rel.columns || '*');
    if (!subParsed.columns.includes('*') && subParsed.columns.length) {
      const wanted = subParsed.columns.filter(c => childCols.includes(c));
      if (wanted.length) selectList = wanted.map(quoteIdent).join(', ');
    }

    const rows = db.prepare(`SELECT ${selectList} FROM ${quoteIdent(def.child)}${whereSql}`).all(...args);
    if (def.many) return rows;
    return rows[0] ?? null;
  }

  _execInsert(isUpsert = false) {
    const rows = this.payload || [];
    if (!rows.length) return { data: [], error: null };

    const written = [];
    db.exec('BEGIN');
    try {
      for (const row of rows) {
        const prepared = this._prepareWrite(row, 'insert');
        const cols = Object.keys(prepared);
        const placeholders = cols.map(() => '?').join(', ');
        const sql = isUpsert
          ? `INSERT INTO ${quoteIdent(this.table)} (${cols.map(quoteIdent).join(', ')}) VALUES (${placeholders})`
          : `INSERT INTO ${quoteIdent(this.table)} (${cols.map(quoteIdent).join(', ')}) VALUES (${placeholders})`;
        const info = db.prepare(sql).run(...cols.map(c => prepared[c]));

        // Baca kembali baris lengkap agar default server (id, created_at,
        // status, dsb.) ikut terkirim ke frontend seperti PostgREST.
        const keyCol = prepared.id ? 'id' : 'rowid';
        const keyVal = prepared.id || info.lastInsertRowid;
        const full = db.prepare(
          `SELECT * FROM ${quoteIdent(this.table)} WHERE ${quoteIdent(keyCol)} = ?`
        ).get(keyVal);
        written.push(full || prepared);
      }
      db.exec('COMMIT');
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch { /* sudah */ }
      return { data: null, error: { message: err.message, code: 'INSERT_FAILED', status: 400 } };
    }

    // Kembalikan baris yang ditulis, diproyeksikan sesuai select
    const parsed = parseSelect(this.selectStr);
    const data = written.map(r => this._projectRow(r, parsed));
    return { data, error: null };
  }

  _execUpdate() {
    const access = accessFilterFor(this.table, this.ctx);
    const where = this._whereClause(access ? [access] : []);

    const prepared = this._prepareWrite(this.payload, 'update');
    const cols = Object.keys(prepared);
    if (!cols.length) return { data: [], error: null };

    const setSql = cols.map(c => `${quoteIdent(c)} = ?`).join(', ');
    const sql = `UPDATE ${quoteIdent(this.table)} SET ${setSql}${where.sql} RETURNING *`;
    const rows = db.prepare(sql).all(...cols.map(c => prepared[c]), ...where.args);

    const parsed = parseSelect(this.selectStr);
    return { data: rows.map(r => this._projectRow(r, parsed)), error: null };
  }

  _execDelete() {
    const access = accessFilterFor(this.table, this.ctx);
    const where = this._whereClause(access ? [access] : []);
    const rows = db.prepare(`DELETE FROM ${quoteIdent(this.table)}${where.sql} RETURNING *`).all(...where.args);
    return { data: rows, error: null };
  }

  /** Validasi kolom + isi default untuk insert/update. */
  _prepareWrite(payload, mode) {
    const cols = columnsOf(this.table);
    const out = {};

    for (const [key, value] of Object.entries(payload || {})) {
      if (!cols.has(key)) {
        throw new HttpError(400, 'INVALID_COLUMN', `Kolom "${key}" tidak ada di tabel ${this.table}`);
      }
      out[key] = normalizeValue(value);
    }

    if (mode === 'insert') {
      // UUID otomatis untuk primary key id
      if (cols.has('id') && !out.id) out.id = crypto.randomUUID();
    }

    // Nilai yang tidak boleh diubah klien
    delete out.created_at;
    delete out.updated_at;

    return out;
  }
}

// ------------------------------------------------------------
// Helper nilai
// ------------------------------------------------------------

function normalizeValue(value) {
  if (value === undefined) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (value !== null && typeof value === 'object') return JSON.stringify(value);
  return value;
}

function coerceValue(value) {
  if (typeof value === 'boolean') return value ? 1 : 0;
  // PostgREST mengirim boolean sebagai "true"/"false"; SQLite menyimpan 1/0.
  if (value === 'true') return 1;
  if (value === 'false') return 0;
  return value;
}

function mapOperator(op) {
  const allowed = new Set(['=', '<>', '>', '>=', '<', '<=', 'LIKE', 'ILIKE', 'IS']);
  const upper = String(op).toUpperCase();
  if (upper === 'LIKE') return 'LIKE';
  if (allowed.has(upper)) return upper;
  return '=';
}

// ------------------------------------------------------------
// Aturan akses (padanan RLS Postgres)
// ------------------------------------------------------------

/**
 * Mengembalikan { sql, args } yang membatasi baris sesuai peran,
 * atau null bila seluruh baris boleh dibaca.
 *
 * `ctx`: { userId, roles: Set, isAdmin }
 *
 * Catatan: pengunjung tanpa login (anon) tetap boleh membaca data
 * profil publik, persis seperti policy `*_public_read` di Supabase.
 */
function accessFilterFor(table, ctx) {
  const { userId, isAdmin } = ctx || {};

  // Tamu: hanya data publik yang boleh dibaca
  if (!userId && !isAdmin) {
    switch (table) {
      case 'businesses':
        return { sql: '"status" = ?', args: ['active'] };
      case 'business_slugs':
        return { sql: '"is_current" = ?', args: [1] };
      case 'profile_links':
        return { sql: '"is_active" = ?', args: [1] };
      default:
        return { sql: '0 = 1', args: [] };
    }
  }

  // Admin boleh semua (padanan private.has_role('admin'))
  if (isAdmin) return null;

  switch (table) {
    case 'accounts':
      // accounts_read_self_or_admin
      if (!userId) return { sql: '0 = 1', args: [] };
      return { sql: '"user_id" = ?', args: [userId] };

    case 'account_roles':
      if (!userId) return { sql: '0 = 1', args: [] };
      return { sql: '"user_id" = ?', args: [userId] };

    case 'resellers':
      // admin atau anggota reseller
      if (!userId) return { sql: '0 = 1', args: [] };
      return {
        sql: `"id" IN (SELECT "reseller_id" FROM "reseller_members" WHERE "user_id" = ?)`,
        args: [userId],
      };

    case 'reseller_members':
      if (!userId) return { sql: '0 = 1', args: [] };
      return { sql: '"user_id" = ?', args: [userId] };

    case 'businesses':
      if (!userId) return { sql: '0 = 1', args: [] };
      return { sql: '"owner_id" = ?', args: [userId] };

    case 'business_slugs':
      if (!userId) return { sql: '0 = 1', args: [] };
      return {
        sql: `"business_id" IN (SELECT "id" FROM "businesses" WHERE "owner_id" = ?)`,
        args: [userId],
      };

    case 'profile_links':
      if (!userId) return { sql: '0 = 1', args: [] };
      return {
        sql: `"business_id" IN (SELECT "id" FROM "businesses" WHERE "owner_id" = ?)`,
        args: [userId],
      };

    case 'cards':
      if (!userId) return { sql: '0 = 1', args: [] };
      return { sql: '"owner_id" = ?', args: [userId] };

    case 'card_batches':
    case 'card_tokens':
    case 'stock_transfers':
    case 'stock_transfer_items':
    case 'card_sales':
    case 'audit_log':
      // admin-only
      return { sql: '0 = 1', args: [] };

    case 'card_claims':
      if (!userId) return { sql: '0 = 1', args: [] };
      return { sql: '"owner_id" = ?', args: [userId] };

    case 'interaction_events':
      if (!userId) return { sql: '0 = 1', args: [] };
      return {
        sql: `"business_id" IN (SELECT "id" FROM "businesses" WHERE "owner_id" = ?)`,
        args: [userId],
      };

    case 'notifications':
      if (!userId) return { sql: '0 = 1', args: [] };
      return { sql: '"user_id" = ?', args: [userId] };

    default:
      return { sql: '0 = 1', args: [] };
  }
}

/** Daftar peran user (dipakai untuk isAdmin). */
function rolesOf(userId) {
  if (!userId) return [];
  return db.prepare('SELECT role FROM account_roles WHERE user_id = ?').all(userId).map(r => r.role);
}

/** Bangun ctx dari user id + peran. */
function contextFor(userId) {
  const roles = rolesOf(userId);
  return {
    userId: userId || null,
    roles: new Set(roles),
    isAdmin: roles.includes('admin'),
  };
}

module.exports = {
  Query,
  HttpError,
  ALLOWED_TABLES,
  assertTable,
  assertColumn,
  columnsOf,
  parseSelect,
  accessFilterFor,
  contextFor,
  rolesOf,
  quoteIdent,
};
