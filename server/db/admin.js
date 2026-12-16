/**
 * SPNB DIGITAL - bootstrap akun admin
 *
 * Dipakai dua tempat:
 *   1. server/db/create-admin.js  (manual: npm run db:admin)
 *   2. server/server.js           (otomatis saat start)
 *
 * Otomatis saat start supaya deployment baru tidak perlu `docker exec`.
 * Aman dijalankan berulang: akun yang sudah ada tidak diubah kecuali
 * ADMIN_FORCE_PASSWORD=true.
 */

const auth = require('../auth');
const { migrate, db } = require('./index');

/**
 * @param {object} opts
 * @param {boolean} [opts.force] - reset password walau akun sudah ada
 * @param {boolean} [opts.quiet] - jangan cetak apa pun bila tidak ada aksi
 * @returns {{action: 'created'|'reset'|'exists'|'skipped'|'error', message?: string}}
 */
function ensureAdmin(opts = {}) {
  const email = auth.normalizeEmail(process.env.ADMIN_EMAIL || '');
  const password = process.env.ADMIN_PASSWORD || '';
  const name = process.env.ADMIN_NAME || 'Administrator';
  const force = opts.force ?? process.env.ADMIN_FORCE_PASSWORD === 'true';

  if (!email) {
    return { action: 'skipped', message: 'ADMIN_EMAIL belum diset' };
  }

  migrate();

  const existing = db.prepare('SELECT * FROM auth_users WHERE email = ?').get(email);
  let userId = existing?.id;
  let action = 'exists';

  if (!existing) {
    if (password.length < 10) {
      return {
        action: 'error',
        message: `ADMIN_PASSWORD minimal 10 karakter (sekarang ${password.length}). Akun admin "${email}" belum dibuat.`,
      };
    }
    const created = auth.adminCreateUser({
      email,
      password,
      metadata: { display_name: name },
    });
    if (created.error) {
      return { action: 'error', message: created.error.message };
    }
    userId = created.user.id;
    action = 'created';
  } else if (force && password.length >= 10) {
    const { salt, hash } = auth.hashPassword(password);
    db.prepare('UPDATE auth_users SET password_hash = ?, password_salt = ? WHERE id = ?')
      .run(hash, salt, userId);
    auth.destroyAllSessions(userId);
    action = 'reset';
  }

  // Pastikan profil + role admin selalu ada, termasuk untuk akun lama.
  db.prepare(
    'INSERT INTO accounts (user_id, display_name) VALUES (?, ?) ON CONFLICT (user_id) DO UPDATE SET display_name = excluded.display_name'
  ).run(userId, name);
  db.prepare("INSERT OR IGNORE INTO account_roles (user_id, role) VALUES (?, 'admin')").run(userId);
  db.prepare("INSERT OR IGNORE INTO account_roles (user_id, role) VALUES (?, 'owner')").run(userId);

  return { action };
}

module.exports = { ensureAdmin };
