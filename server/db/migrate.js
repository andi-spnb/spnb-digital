/**
 * SPNB DIGITAL - Migrasi skema database.
 * Aman dijalankan berulang (semua statement idempotent).
 */

require('../config');
const { migrate, DB_PATH } = require('./index');

try {
  migrate();
  console.log(`✅ Migrasi selesai: ${DB_PATH}`);
} catch (err) {
  console.error('❌ Migrasi gagal:', err.message);
  process.exit(1);
}
