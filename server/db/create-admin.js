/**
 * SPNB DIGITAL - Buat / reset akun admin.
 *
 * Pemakaian:
 *   ADMIN_EMAIL=admin@spnbdigital.id ADMIN_PASSWORD=rahasia123 npm run db:admin
 *
 * Opsi:
 *   ADMIN_FORCE_PASSWORD=true  -> reset password meski akun sudah ada
 */

require('../config');
const auth = require('../auth');
const { migrate, db, uuid } = require('./index');

const email = auth.normalizeEmail(process.env.ADMIN_EMAIL || '');
const password = process.env.ADMIN_PASSWORD || '';
const name = process.env.ADMIN_NAME || 'Administrator';
const force = process.env.ADMIN_FORCE_PASSWORD === 'true';

function main() {
  if (!email) {
    console.error('❌ ADMIN_EMAIL belum diset.');
    process.exit(1);
  }

  migrate();

  const existing = db.prepare('SELECT * FROM auth_users WHERE email = ?').get(email);
  let userId = existing?.id;

  if (!existing) {
    if (password.length < 10) {
      console.error('❌ ADMIN_PASSWORD minimal 10 karakter untuk akun admin.');
      process.exit(1);
    }
    const created = auth.adminCreateUser({
      email,
      password,
      metadata: { display_name: name },
    });
    if (created.error) {
      console.error('❌ Gagal membuat admin:', created.error.message);
      process.exit(1);
    }
    userId = created.user.id;
    console.log(`✅ Admin dibuat: ${email}`);
  } else if (force) {
    if (password.length < 10) {
      console.error('❌ ADMIN_PASSWORD minimal 10 karakter untuk reset.');
      process.exit(1);
    }
    const { salt, hash } = auth.hashPassword(password);
    db.prepare('UPDATE auth_users SET password_hash = ?, password_salt = ? WHERE id = ?')
      .run(hash, salt, userId);
    auth.destroyAllSessions(userId);
    console.log(`✅ Password admin "${email}" direset.`);
  } else {
    console.log(`ℹ️  Admin "${email}" sudah ada. Password tidak diubah.`);
    console.log('   Set ADMIN_FORCE_PASSWORD=true untuk reset.');
  }

  // Pastikan account + role admin ada
  db.prepare(
    'INSERT INTO accounts (user_id, display_name) VALUES (?, ?) ON CONFLICT (user_id) DO UPDATE SET display_name = excluded.display_name'
  ).run(userId, name);
  db.prepare("INSERT OR IGNORE INTO account_roles (user_id, role) VALUES (?, 'admin')").run(userId);
  db.prepare("INSERT OR IGNORE INTO account_roles (user_id, role) VALUES (?, 'owner')").run(userId);

  console.log('✅ Selesai. Akun siap dipakai login.');
}

main();
