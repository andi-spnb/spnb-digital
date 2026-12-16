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
const { ensureAdmin } = require('./admin');

const force = process.env.ADMIN_FORCE_PASSWORD === 'true';
const result = ensureAdmin({ force });

switch (result.action) {
  case 'created':
    console.log(`✅ Admin dibuat: ${process.env.ADMIN_EMAIL}`);
    break;
  case 'reset':
    console.log(`✅ Password admin "${process.env.ADMIN_EMAIL}" direset.`);
    break;
  case 'exists':
    console.log(`ℹ️  Admin "${process.env.ADMIN_EMAIL}" sudah ada. Password tidak diubah.`);
    console.log('   Set ADMIN_FORCE_PASSWORD=true untuk reset.');
    break;
  case 'skipped':
    console.error(`❌ ${result.message}`);
    process.exit(1);
    break;
  default:
    console.error(`❌ Gagal membuat admin: ${result.message}`);
    process.exit(1);
}

console.log('✅ Selesai. Akun siap dipakai login.');
