/**
 * SPNB DIGITAL - Autentikasi (port Supabase Auth subset)
 *
 * Fitur yang ditiru:
 *   signUp, signInWithPassword (email/phone), signOut, getUser,
 *   getSession, updateUser, resend (konfirmasi email),
 *   onAuthStateChange (di sisi client).
 *
 * Token: akses token JWT-like (HMAC, bukan JWT asli) + refresh token
 * opaque yang disimpan di tabel auth_sessions.
 */

const crypto = require('node:crypto');
const { db, uuid, nowIso, transaction } = require('../db');

const ACCESS_TTL_SEC = parseInt(process.env.ACCESS_TOKEN_TTL_SEC || '3600', 10);
const REFRESH_TTL_SEC = parseInt(process.env.REFRESH_TTL_SEC || `${30 * 24 * 3600}`, 10);
const EMAIL_TOKEN_TTL_SEC = 24 * 3600;

function jwtSecret() {
  const s = process.env.JWT_SECRET;
  if (!s || s.length < 16) {
    throw new Error('JWT_SECRET belum diset (minimal 16 karakter). Set di .env');
  }
  return s;
}

// ------------------------------------------------------------
// Password hashing (scrypt, built-in crypto)
// ------------------------------------------------------------

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { salt, hash };
}

function verifyPassword(password, salt, expectedHash) {
  try {
    const actual = crypto.scryptSync(password, salt, 64);
    const expected = Buffer.from(expectedHash, 'hex');
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

// ------------------------------------------------------------
// Access token (HMAC-signed, payload base64url)
// ------------------------------------------------------------

function b64url(buf) {
  return Buffer.from(buf).toString('base64url');
}

function signAccessToken(userId) {
  const payload = {
    sub: userId,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + ACCESS_TTL_SEC,
    role: 'authenticated',
  };
  const body = b64url(JSON.stringify(payload));
  const sig = crypto.createHmac('sha256', jwtSecret()).update(body).digest('base64url');
  return `${body}.${sig}`;
}

function verifyAccessToken(token) {
  if (!token || typeof token !== 'string') return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const expected = crypto.createHmac('sha256', jwtSecret()).update(body).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!payload.sub || payload.exp * 1000 < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------
// Session / refresh token
// ------------------------------------------------------------

/**
 * Bentuk session mengikuti supabase-js: snake_case + access_token.
 * Dipakai di semua respons agar frontend tidak perlu diubah.
 */
function sessionShape(userId, refreshToken, expiresAt) {
  return {
    access_token: signAccessToken(userId),
    refresh_token: refreshToken,
    token_type: 'bearer',
    expires_in: ACCESS_TTL_SEC,
    expires_at: Math.floor(new Date(expiresAt).getTime() / 1000),
    user: null, // diisi pemanggil
  };
}

function createSession(userId, userAgent) {
  const id = uuid();
  const refreshToken = crypto.randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + REFRESH_TTL_SEC * 1000).toISOString();
  db.prepare(
    'INSERT INTO auth_sessions (id, user_id, refresh_token, user_agent, expires_at) VALUES (?, ?, ?, ?, ?)'
  ).run(id, userId, refreshToken, userAgent || null, expiresAt);
  return sessionShape(userId, refreshToken, expiresAt);
}

function rotateSession(refreshToken) {
  const token = String(refreshToken || '');
  if (!token) return null;
  const row = db.prepare(
    `SELECT s.id, s.user_id, s.expires_at, u.email, u.user_metadata
     FROM auth_sessions s JOIN auth_users u ON u.id = s.user_id
     WHERE s.refresh_token = ?`
  ).get(token);
  if (!row) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) {
    db.prepare('DELETE FROM auth_sessions WHERE id = ?').run(row.id);
    return null;
  }
  const newRefresh = crypto.randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + REFRESH_TTL_SEC * 1000).toISOString();
  transaction(() => {
    db.prepare('UPDATE auth_sessions SET refresh_token = ?, expires_at = ? WHERE id = ?')
      .run(newRefresh, expiresAt, row.id);
  });
  return {
    user: publicUser({ id: row.user_id, email: row.email, user_metadata: row.user_metadata }),
    session: sessionShape(row.user_id, newRefresh, expiresAt),
  };
}

function destroySession(refreshToken) {
  db.prepare('DELETE FROM auth_sessions WHERE refresh_token = ?').run(refreshToken || '');
}

function destroyAllSessions(userId) {
  db.prepare('DELETE FROM auth_sessions WHERE user_id = ?').run(userId);
}

// ------------------------------------------------------------
// Public user shape (meniru Supabase user object)
// ------------------------------------------------------------

function publicUser(row) {
  if (!row) return null;
  let metadata = {};
  try { metadata = JSON.parse(row.user_metadata || '{}'); } catch { /* kosong */ }
  return {
    id: row.id,
    email: row.email,
    phone: metadata.phone_e164 || null,
    email_confirmed_at: row.email_confirmed ? row.created_at : null,
    created_at: row.created_at,
    user_metadata: metadata,
    app_metadata: { provider: 'email' },
  };
}

function getUserById(userId) {
  const row = db.prepare('SELECT * FROM auth_users WHERE id = ?').get(userId);
  return publicUser(row);
}

// ------------------------------------------------------------
// Signup / signin / email confirmation
// ------------------------------------------------------------

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

/**
 * Daftar akun baru. Meniru perilaku Supabase:
 * - Kalau konfirmasi email wajib (env REQUIRE_EMAIL_CONFIRMATION=true),
 *   balik { user } tanpa session + kirim token konfirmasi.
 * - Kalau tidak wajib, langsung balik { user, session }.
 */
function signUp({ email, password, metadata, emailRedirectTo, requireConfirmation }) {
  const normEmail = normalizeEmail(email);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(normEmail)) {
    return { error: { message: 'Format email tidak valid', status: 400 } };
  }
  if (!password || String(password).length < 6) {
    return { error: { message: 'Password minimal 6 karakter', status: 400 } };
  }

  const existing = db.prepare('SELECT id FROM auth_users WHERE email = ?').get(normEmail);
  if (existing) {
    // Supabase membalas sukses generik agar tidak membocorkan keberadaan akun
    return { user: { id: existing.id, email: normEmail }, session: null, existing: true };
  }

  const id = uuid();
  const { salt, hash } = hashPassword(password);
  const metaJson = JSON.stringify(metadata || {});

  transaction(() => {
    db.prepare(
      'INSERT INTO auth_users (id, email, password_hash, password_salt, user_metadata, email_confirmed) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(id, normEmail, hash, salt, metaJson, requireConfirmation ? 0 : 1);
  });

  let confirmToken = null;
  if (requireConfirmation) {
    confirmToken = crypto.randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + EMAIL_TOKEN_TTL_SEC * 1000).toISOString();
    db.prepare('INSERT INTO auth_email_tokens (token, user_id, kind, expires_at) VALUES (?, ?, ?, ?)')
      .run(confirmToken, id, 'signup', expiresAt);
  }

  const user = getUserById(id);
  if (requireConfirmation) {
    return { user, session: null, confirmToken };
  }
  const session = createSession(id, null);
  return { user, session, confirmToken: null };
}

function signInWithPassword({ email, phone, password }) {
  let row;
  if (email) {
    row = db.prepare('SELECT * FROM auth_users WHERE email = ?').get(normalizeEmail(email));
  } else if (phone) {
    // login via phone: cari metadata.phone_e164
    const rows = db.prepare('SELECT * FROM auth_users').all();
    row = rows.find(r => {
      try { return JSON.parse(r.user_metadata || '{}').phone_e164 === phone; } catch { return false; }
    });
  }
  if (!row) {
    return { error: { message: 'Invalid login credentials', status: 400 } };
  }
  if (row.banned) {
    return { error: { message: 'Akun dinonaktifkan', status: 403 } };
  }
  if (!verifyPassword(password, row.password_salt, row.password_hash)) {
    return { error: { message: 'Invalid login credentials', status: 400 } };
  }
  const session = createSession(row.id, null);
  return { user: publicUser(row), session };
}

function confirmEmail(token) {
  const row = db.prepare(
    "SELECT * FROM auth_email_tokens WHERE token = ? AND kind = 'signup' AND used_at IS NULL"
  ).get(token || '');
  if (!row || new Date(row.expires_at).getTime() < Date.now()) {
    return { error: { message: 'Token konfirmasi tidak valid atau kedaluwarsa', status: 400 } };
  }
  transaction(() => {
    db.prepare('UPDATE auth_users SET email_confirmed = 1 WHERE id = ?').run(row.user_id);
    db.prepare('UPDATE auth_email_tokens SET used_at = ? WHERE token = ?').run(nowIso(), token);
  });
  const user = getUserById(row.user_id);
  const session = createSession(row.user_id, null);
  return { user, session };
}

function resendConfirmation(email) {
  const row = db.prepare('SELECT * FROM auth_users WHERE email = ?').get(normalizeEmail(email));
  if (!row || row.email_confirmed) {
    // Balasan generik
    return { ok: true };
  }
  const token = crypto.randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + EMAIL_TOKEN_TTL_SEC * 1000).toISOString();
  db.prepare('INSERT INTO auth_email_tokens (token, user_id, kind, expires_at) VALUES (?, ?, ?, ?)')
    .run(token, row.id, 'signup', expiresAt);
  return { ok: true, confirmToken: token };
}

function updateUser(userId, { password, metadata }) {
  if (password) {
    if (String(password).length < 6) {
      return { error: { message: 'Password minimal 6 karakter', status: 400 } };
    }
    const { salt, hash } = hashPassword(password);
    db.prepare('UPDATE auth_users SET password_hash = ?, password_salt = ? WHERE id = ?')
      .run(hash, salt, userId);
    // Reset semua sesi setelah ganti password
    destroyAllSessions(userId);
  }
  if (metadata) {
    const row = db.prepare('SELECT user_metadata FROM auth_users WHERE id = ?').get(userId);
    let current = {};
    try { current = JSON.parse(row?.user_metadata || '{}'); } catch { /* kosong */ }
    db.prepare('UPDATE auth_users SET user_metadata = ? WHERE id = ?')
      .run(JSON.stringify({ ...current, ...metadata }), userId);
  }
  return { user: getUserById(userId) };
}

/** Konfirmasi email manual oleh admin (untuk setup awal). */
function adminConfirmEmail(email) {
  db.prepare('UPDATE auth_users SET email_confirmed = 1 WHERE email = ?').run(normalizeEmail(email));
}

/** Buat user baru oleh admin (langsung confirmed). */
function adminCreateUser({ email, password, metadata }) {
  const normEmail = normalizeEmail(email);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(normEmail)) {
    return { error: { message: 'Format email tidak valid', status: 400 } };
  }
  if (!password || String(password).length < 6) {
    return { error: { message: 'Password minimal 6 karakter', status: 400 } };
  }
  const existing = db.prepare('SELECT id FROM auth_users WHERE email = ?').get(normEmail);
  if (existing) {
    return { error: { message: 'Email sudah terdaftar', status: 409 } };
  }
  const id = uuid();
  const { salt, hash } = hashPassword(password);
  db.prepare(
    'INSERT INTO auth_users (id, email, password_hash, password_salt, user_metadata, email_confirmed) VALUES (?, ?, ?, ?, ?, 1)'
  ).run(id, normEmail, hash, salt, JSON.stringify(metadata || {}));
  return { user: getUserById(id) };
}

module.exports = {
  hashPassword,
  verifyPassword,
  signAccessToken,
  verifyAccessToken,
  createSession,
  rotateSession,
  destroySession,
  destroyAllSessions,
  publicUser,
  getUserById,
  signUp,
  signInWithPassword,
  confirmEmail,
  resendConfirmation,
  updateUser,
  adminConfirmEmail,
  adminCreateUser,
  normalizeEmail,
  ACCESS_TTL_SEC,
  REFRESH_TTL_SEC,
};
