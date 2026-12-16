/**
 * SPNB DIGITAL - Server HTTP
 *
 * Menyediakan:
 *   1. API kompatibel supabase-js:
 *      - POST /auth/v1/signup|token|logout|resend|user|recover
 *      - GET  /auth/v1/user
 *      - GET/POST/PATCH/DELETE /rest/v1/:table
 *      - POST /rest/v1/rpc/:fn
 *      - POST /storage/v1/object/:bucket/:path
 *      - GET  /storage/v1/object/public/:bucket/:path
 *   2. File statis frontend (index.html, js/, css/).
 *
 * Semua respons berbentuk sama seperti Supabase agar shim di browser
 * tidak perlu penerjemahan khusus.
 */

const express = require('express');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');

require('./config'); // muat .env lebih awal
const auth = require('./auth');
const { Query, contextFor, HttpError } = require('./db/query');
const { callRpc, RpcError } = require('./rpc');
const { migrate } = require('./db');

const APP_DIR = path.join(__dirname, '..');
const ROOT_DIR = path.join(__dirname, '..', '..');

/**
 * Path relatif di .env ditafsirkan relatif ke root proyek,
 * konsisten dengan server/db/index.js.
 */
function resolvePath(value, fallback) {
  if (!value) return fallback;
  return path.isAbsolute(value) ? value : path.join(ROOT_DIR, value);
}

const UPLOAD_DIR = resolvePath(process.env.UPLOAD_DIR, path.join(__dirname, 'data', 'uploads'));
const PORT = parseInt(process.env.PORT || '3000', 10);

fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.json({ limit: '12mb' }));

// ------------------------------------------------------------
// Util
// ------------------------------------------------------------

function bearer(req) {
  const header = req.get('authorization') || '';
  const m = header.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : null;
}

/** Ambil user id dari access token; null bila tidak ada/expired. */
function userIdFromRequest(req) {
  const token = bearer(req);
  if (!token) return null;
  const payload = auth.verifyAccessToken(token);
  return payload ? payload.sub : null;
}

function supabaseError(res, status, message, code = 'ERROR') {
  return res.status(status).json({ error: code, message, msg: message, code: status });
}

function requireUser(req, res) {
  const userId = userIdFromRequest(req);
  if (!userId) {
    supabaseError(res, 401, 'Not authenticated', 'UNAUTHORIZED');
    return null;
  }
  return userId;
}

// ------------------------------------------------------------
// AUTH
// ------------------------------------------------------------

app.post('/auth/v1/signup', (req, res) => {
  try {
    const { email, password, data, options } = req.body || {};
    const requireConfirmation = process.env.REQUIRE_EMAIL_CONFIRMATION === 'true';
    const result = auth.signUp({
      email,
      password,
      metadata: data || {},
      emailRedirectTo: options?.emailRedirectTo,
      requireConfirmation,
    });

    if (result.error) {
      return supabaseError(res, result.error.status || 400, result.error.message, 'SIGNUP_ERROR');
    }

    // Kirim tautan konfirmasi bila diperlukan (mode tanpa SMTP: tulis ke log)
    if (result.confirmToken) {
      const base = process.env.PUBLIC_URL || `http://localhost:${PORT}`;
      const link = `${base}/#access_token_confirm=${result.confirmToken}`;
      console.log(`📧 Konfirmasi email untuk ${email}: ${link}`);
      if (process.env.EXPOSE_CONFIRM_LINK === 'true') {
        result.confirmationLink = link;
      }
    }

    return res.status(200).json({
      access_token: result.session?.access_token || null,
      token_type: result.session ? 'bearer' : null,
      expires_in: result.session?.expires_in || null,
      refresh_token: result.session?.refresh_token || null,
      user: result.user,
      session: result.session,
      confirmation_link: result.confirmationLink,
    });
  } catch (err) {
    console.error('signup error:', err.message);
    return supabaseError(res, 500, err.message, 'SIGNUP_FAILED');
  }
});

app.post('/auth/v1/token', (req, res) => {
  const grantType = req.query.grant_type || req.body?.grant_type;
  try {
    if (grantType === 'password') {
      const { email, phone, password } = req.body || {};
      const result = auth.signInWithPassword({ email, phone, password });
      if (result.error) {
        return res.status(result.error.status || 400).json({
          error: 'invalid_grant',
          error_description: result.error.message,
          message: result.error.message,
          code: result.error.status || 400,
        });
      }
      return res.status(200).json({
        access_token: result.session.access_token,
        token_type: 'bearer',
        expires_in: result.session.expires_in,
        refresh_token: result.session.refresh_token,
        user: result.user,
      });
    }

    if (grantType === 'refresh_token') {
      const rotated = auth.rotateSession(req.body?.refresh_token);
      if (!rotated) {
        return res.status(400).json({
          error: 'invalid_grant',
          error_description: 'Invalid Refresh Token: Refresh Token Not Found',
          message: 'Invalid Refresh Token',
        });
      }
      return res.status(200).json({
        access_token: rotated.session.access_token,
        token_type: 'bearer',
        expires_in: rotated.session.expires_in,
        refresh_token: rotated.session.refresh_token,
        user: rotated.user,
      });
    }

    return supabaseError(res, 400, 'Unsupported grant_type', 'BAD_REQUEST');
  } catch (err) {
    return supabaseError(res, 500, err.message, 'TOKEN_FAILED');
  }
});

app.post('/auth/v1/logout', (req, res) => {
  auth.destroySession(req.body?.refresh_token);
  // Hapus semua sesi user bila access token valid (logout penuh)
  const userId = userIdFromRequest(req);
  if (userId) auth.destroyAllSessions(userId);
  return res.status(204).end();
});

app.get('/auth/v1/user', (req, res) => {
  const userId = requireUser(req, res);
  if (!userId) return;
  const user = auth.getUserById(userId);
  if (!user) return supabaseError(res, 404, 'User not found', 'NOT_FOUND');
  return res.status(200).json(user);
});

app.put('/auth/v1/user', (req, res) => {
  const userId = requireUser(req, res);
  if (!userId) return;
  const { password, data } = req.body || {};
  const result = auth.updateUser(userId, { password, metadata: data });
  if (result.error) return supabaseError(res, result.error.status || 400, result.error.message);
  return res.status(200).json(result.user);
});

app.post('/auth/v1/resend', (req, res) => {
  const payload = req.body || {};
  const email = payload.email || payload.type === undefined ? payload.email : payload.email;
  const result = auth.resendConfirmation(email || '');
  if (result.confirmToken) {
    const base = process.env.PUBLIC_URL || `http://localhost:${PORT}`;
    console.log(`📧 Kirim ulang konfirmasi untuk ${email}: ${base}/#access_token_confirm=${result.confirmToken}`);
    if (process.env.EXPOSE_CONFIRM_LINK === 'true') {
      return res.status(200).json({ message: 'Konfirmasi dikirim', confirmation_link: `${base}/#access_token_confirm=${result.confirmToken}` });
    }
  }
  return res.status(200).json({ message: 'Konfirmasi dikirim' });
});

/** Konfirmasi email via token (dipakai halaman publik). */
app.post('/auth/v1/confirm', (req, res) => {
  const { token } = req.body || {};
  const result = auth.confirmEmail(token);
  if (result.error) return supabaseError(res, 400, result.error.message, 'CONFIRM_FAILED');
  return res.status(200).json({
    access_token: result.session.access_token,
    refresh_token: result.session.refresh_token,
    expires_in: result.session.expires_in,
    user: result.user,
  });
});

// ------------------------------------------------------------
// REST (PostgREST-compatible)
// ------------------------------------------------------------

function buildQuery(table, req) {
  const userId = userIdFromRequest(req);
  const ctx = contextFor(userId);
  const q = new Query(table, ctx);

  const method = req.method.toUpperCase();

  if (method === 'GET') {
    q.select(req.query.select || '*');
    applyFilters(q, req.query);
    applyOrder(q, req.query);
    applyRange(q, req);
    const prefer = req.get('prefer') || '';
    if (prefer.includes('count=exact')) q.wantCount = true;
    const accept = req.get('accept') || '';
    if (accept.includes('application/vnd.pgrst.object')) q.single();
    return q;
  }

  if (method === 'POST') {
    q.insert(req.body);
    q.select(req.query.select || '*');
    return q;
  }

  if (method === 'PATCH') {
    q.update(req.body);
    q.select(req.query.select || '*');
    applyFilters(q, req.query);
    return q;
  }

  if (method === 'DELETE') {
    q.delete();
    applyFilters(q, req.query);
    return q;
  }

  throw new HttpError(405, 'METHOD_NOT_ALLOWED', 'Metode tidak didukung');
}

/** Terjemahkan query string filter PostgREST (?col=eq.value) */
function applyFilters(q, query) {
  for (const [key, value] of Object.entries(query)) {
    if (['select', 'order', 'limit', 'offset', 'on_conflict'].includes(key)) continue;

    // ?or=(a.eq.x,b.eq.y)
    if (key === 'or') {
      q.or(String(value).replace(/^\(|\)$/g, ''));
      continue;
    }

    const raw = String(value);
    const m = raw.match(/^([a-z]+)\.(.*)$/s);
    if (!m) { q.eq(key, raw); continue; }

    const [, op, val] = m;
    switch (op) {
      case 'eq': q.eq(key, val); break;
      case 'neq': q.neq(key, val); break;
      case 'gt': q.gt(key, val); break;
      case 'gte': q.gte(key, val); break;
      case 'lt': q.lt(key, val); break;
      case 'lte': q.lte(key, val); break;
      case 'like': q.like(key, val); break;
      case 'ilike': q.ilike(key, val); break;
      case 'is':
        q.is(key, val === 'null' ? null : val);
        break;
      case 'in': {
        const list = val.replace(/^\(|\)$/g, '').split(',').map(s => s.trim()).filter(Boolean);
        q.in(key, list);
        break;
      }
      default: q.eq(key, raw);
    }
  }
}

function applyOrder(q, query) {
  if (!query.order) return;
  for (const chunk of String(query.order).split(',')) {
    const [col, dir] = chunk.split('.');
    if (col) q.order(col, { ascending: dir !== 'desc' });
  }
}

function applyRange(q, req) {
  if (req.query.limit) q.limit(parseInt(req.query.limit, 10));
  if (req.query.offset) q.offsetCount = parseInt(req.query.offset, 10);
  const range = req.get('range');
  if (range) {
    const m = range.match(/^(\d+)-(\d+)$/);
    if (m) q.range(parseInt(m[1], 10), parseInt(m[2], 10));
  }
}

async function restHandler(req, res) {
  const table = req.params.table;
  try {
    const q = buildQuery(table, req);
    const result = await q.execute();

    if (result.error) {
      const status = result.error.status || 400;
      return res.status(status).json({
        code: result.error.code || 'ERROR',
        message: result.error.message,
        details: null,
        hint: null,
      });
    }

    const prefer = req.get('prefer') || '';
    if (req.method === 'POST' && prefer.includes('return=representation')) {
      return res.status(201).json(Array.isArray(result.data) ? result.data : [result.data]);
    }
    if (req.method === 'POST') {
      return res.status(201).json(result.data);
    }
    return res.status(200).json(result.data);
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    return res.status(status).json({
      code: err.code || 'ERROR',
      message: err.message,
    });
  }
}

app.get('/rest/v1/:table', restHandler);
app.post('/rest/v1/:table', restHandler);
app.patch('/rest/v1/:table', restHandler);
app.delete('/rest/v1/:table', restHandler);

app.post('/rest/v1/rpc/:fn', (req, res) => {
  const userId = userIdFromRequest(req);
  try {
    const data = callRpc(req.params.fn, req.body || {}, userId);
    return res.status(200).json(data === undefined ? null : data);
  } catch (err) {
    if (err instanceof RpcError) {
      return res.status(err.status || 400).json({
        code: err.code || 'RPC_ERROR',
        message: err.message,
        details: null,
        hint: null,
      });
    }
    console.error('rpc error:', err);
    return res.status(500).json({ code: 'INTERNAL', message: err.message });
  }
});

// ------------------------------------------------------------
// STORAGE (subset: upload, public URL, remove)
// ------------------------------------------------------------

const ALLOWED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const MAX_UPLOAD = 2 * 1024 * 1024;

app.post('/storage/v1/object/:bucket/*objectPath', express.raw({ type: '*/*', limit: '12mb' }), (req, res) => {
  const userId = requireUser(req, res);
  if (!userId) return;

  const bucket = req.params.bucket;
  // Express 5: wildcard tersedia sebagai array
  const objectPath = Array.isArray(req.params.objectPath)
    ? req.params.objectPath.join('/')
    : String(req.params.objectPath || '');

  if (bucket !== 'business-assets') {
    return res.status(400).json({ statusCode: '404', error: 'Bucket not found', message: 'Bucket not found' });
  }
  if (!objectPath || objectPath.includes('..')) {
    return res.status(400).json({ statusCode: '400', error: 'Invalid path', message: 'Invalid path' });
  }
  // Wajib folder pertama = user id (padanan policy storage.foldername)
  const folder = objectPath.split('/')[0];
  if (folder !== userId) {
    return res.status(403).json({ statusCode: '403', error: 'Unauthorized', message: 'new row violates row-level security policy' });
  }

  const contentType = (req.get('content-type') || 'application/octet-stream').split(';')[0].trim();
  if (!ALLOWED_MIME.has(contentType)) {
    return res.status(400).json({ statusCode: '415', error: 'InvalidMimeType', message: 'Format file tidak didukung' });
  }
  const body = Buffer.isBuffer(req.body) ? req.body : Buffer.from([]);
  if (!body.length) {
    return res.status(400).json({ statusCode: '400', error: 'EmptyBody', message: 'File kosong' });
  }
  if (body.length > MAX_UPLOAD) {
    return res.status(413).json({ statusCode: '413', error: 'PayloadTooLarge', message: 'Ukuran file maksimal 2MB' });
  }

  const safeName = objectPath.replace(/[^A-Za-z0-9._/-]/g, '_');
  const target = path.join(UPLOAD_DIR, bucket, safeName);
  if (!target.startsWith(path.join(UPLOAD_DIR, bucket))) {
    return res.status(400).json({ statusCode: '400', error: 'Invalid path', message: 'Invalid path' });
  }

  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, body);

  return res.status(200).json({
    Key: `${bucket}/${safeName}`,
    Id: crypto.randomUUID(),
  });
});

app.delete('/storage/v1/object/:bucket', (req, res) => {
  const userId = requireUser(req, res);
  if (!userId) return;
  const bucket = req.params.bucket;
  const prefixes = Array.isArray(req.body?.prefixes) ? req.body.prefixes : [];
  const removed = [];
  for (const prefix of prefixes) {
    if (!String(prefix).startsWith(`${userId}/`)) continue;
    const safeName = String(prefix).replace(/[^A-Za-z0-9._/-]/g, '_');
    const target = path.join(UPLOAD_DIR, bucket, safeName);
    if (fs.existsSync(target)) {
      fs.unlinkSync(target);
      removed.push({ name: prefix });
    }
  }
  return res.status(200).json(removed);
});

// File publik
app.get('/storage/v1/object/public/:bucket/*objectPath', (req, res) => {
  const bucket = req.params.bucket;
  const objectPath = Array.isArray(req.params.objectPath)
    ? req.params.objectPath.join('/')
    : String(req.params.objectPath || '');
  const safeName = objectPath.replace(/[^A-Za-z0-9._/-]/g, '_');
  const target = path.join(UPLOAD_DIR, bucket, safeName);
  if (!target.startsWith(path.join(UPLOAD_DIR, bucket)) || !fs.existsSync(target)) {
    return res.status(404).json({ statusCode: '404', error: 'not_found', message: 'Object not found' });
  }
  res.set('Cache-Control', 'public, max-age=31536000, immutable');
  return res.sendFile(target);
});

// ------------------------------------------------------------
// Health & file statis
// ------------------------------------------------------------

app.get('/api/health', (req, res) => {
  return res.status(200).json({
    status: 'ok',
    app: 'SPNB DIGITAL',
    env: process.env.NODE_ENV || 'development',
    time: new Date().toISOString(),
  });
});

app.use(express.static(APP_DIR, {
  index: 'index.html',
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
  },
}));

// SPA fallback
app.use((req, res, next) => {
  if (req.method !== 'GET' || req.path.startsWith('/api/') || req.path.startsWith('/rest/') ||
      req.path.startsWith('/auth/') || req.path.startsWith('/storage/')) {
    return next();
  }
  return res.sendFile(path.join(APP_DIR, 'index.html'));
});

// Error handler
app.use((err, req, res, next) => {
  console.error('Unhandled error:', err);
  if (res.headersSent) return next(err);
  return res.status(500).json({ error: 'INTERNAL', message: err.message });
});

// ------------------------------------------------------------
// Start
// ------------------------------------------------------------

function validateProductionConfig() {
  const problems = [];
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 16) {
    problems.push('JWT_SECRET belum diset (minimal 16 karakter)');
  }
  return problems;
}

/**
 * Cek apakah sebuah folder bisa ditulisi proses ini.
 * Dipakai untuk memberi pesan jelas saat volume /data dimiliki root
 * (penyebab container mati dan domain membalas 502).
 */
function checkWritable(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.write-test-${process.pid}`);
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
    return null;
  } catch (err) {
    return `${dir} tidak bisa ditulisi (${err.code || err.message})`;
  }
}

function diagnoseStorage() {
  const { DB_PATH } = require('./db');
  const dirs = [path.dirname(DB_PATH), UPLOAD_DIR];
  const problems = dirs.map(checkWritable).filter(Boolean);
  return problems;
}

function start() {
  if (process.env.NODE_ENV === 'production') {
    const problems = validateProductionConfig();
    if (problems.length) {
      problems.forEach(p => console.error(`❌ ${p}`));
      process.exit(1);
    }
  }

  let storageProblems = [];
  try {
    storageProblems = diagnoseStorage();
  } catch (err) {
    storageProblems = [`database tidak bisa dibuka: ${err.message}`];
  }

  if (storageProblems.length) {
    console.error('');
    console.error('❌ SPNB DIGITAL gagal menyiapkan penyimpanan:');
    storageProblems.forEach(p => console.error(`   - ${p}`));
    console.error(`   uid proses: ${typeof process.getuid === 'function' ? process.getuid() : 'n/a'}`);
    console.error(`   DB_PATH   : ${process.env.DB_PATH || '(default)'}`);
    console.error(`   UPLOAD_DIR: ${process.env.UPLOAD_DIR || '(default)'}`);
    console.error('   Perbaikan: pastikan volume /data bisa ditulisi user container.');
    console.error('   Container sudah memakai entrypoint yang menjalankan chown otomatis.');
    console.error('');
    process.exit(1);
  }

  migrate();

  // Bootstrap admin otomatis. Tanpa ini, deployment baru punya database
  // kosong dan semua login gagal dengan "Invalid login credentials".
  try {
    const { ensureAdmin } = require('./db/admin');
    const bootstrap = ensureAdmin();
    if (bootstrap.action === 'created') {
      console.log(`👤 Akun admin dibuat otomatis: ${process.env.ADMIN_EMAIL}`);
    } else if (bootstrap.action === 'reset') {
      console.log(`👤 Password admin direset dari environment: ${process.env.ADMIN_EMAIL}`);
    } else if (bootstrap.action === 'error') {
      console.error(`⚠️  Akun admin belum siap: ${bootstrap.message}`);
    }
  } catch (err) {
    console.error(`⚠️  Gagal menyiapkan akun admin: ${err.message}`);
  }

  app.listen(PORT, () => {
    console.log('');
    console.log('==================================================');
    console.log('✅ SPNB DIGITAL server berjalan');
    console.log(`   Port      : ${PORT}`);
    console.log(`   Env       : ${process.env.NODE_ENV || 'development'}`);
    console.log(`   Public URL: ${process.env.PUBLIC_URL || `http://localhost:${PORT}`}`);
    console.log('==================================================');
    console.log('');
  });
}

if (require.main === module) {
  start();
}

module.exports = { app, start };
