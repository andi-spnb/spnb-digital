/**
 * SPNB DIGITAL - doctor
 *
 * Memeriksa hal-hal yang membuat container gagal start di VPS:
 * environment wajib, hak tulis folder data, dan akses database.
 *
 * Jalankan di dalam container:
 *   docker exec -it <container> node server/doctor.js
 */

require('./config');

const fs = require('node:fs');
const path = require('node:path');

const problems = [];
const notes = [];

function line(ok, label, detail) {
  const mark = ok === null ? '-' : ok ? 'OK  ' : 'FAIL';
  console.log(`[${mark}] ${label}${detail ? ' -> ' + detail : ''}`);
}

console.log('SPNB DIGITAL - doctor');
console.log('='.repeat(52));
console.log(`Node       : ${process.version}`);
console.log(`Platform   : ${process.platform}/${process.arch}`);
console.log(`uid        : ${typeof process.getuid === 'function' ? process.getuid() : 'n/a'}`);
console.log(`cwd        : ${process.cwd()}`);
console.log(`NODE_ENV   : ${process.env.NODE_ENV || '(kosong)'}`);
console.log(`PORT       : ${process.env.PORT || '(default 3000)'}`);
console.log('='.repeat(52));

// 1. Environment wajib
const secret = process.env.JWT_SECRET || '';
if (process.env.NODE_ENV === 'production') {
  if (secret.length < 16) {
    problems.push('JWT_SECRET kosong atau kurang dari 16 karakter');
    line(false, 'JWT_SECRET', secret ? `hanya ${secret.length} karakter` : 'kosong');
  } else {
    line(true, 'JWT_SECRET', `${secret.length} karakter`);
  }
} else {
  line(null, 'JWT_SECRET', 'tidak wajib di luar production');
}

if (!process.env.DB_PATH) notes.push('DB_PATH tidak diset, memakai server/data/spnb.sqlite di dalam image');
if (!process.env.UPLOAD_DIR) notes.push('UPLOAD_DIR tidak diset, memakai server/data/uploads di dalam image');
if (!process.env.PUBLIC_URL) notes.push('PUBLIC_URL tidak diset, tautan QR memakai origin browser');

// 2. node:sqlite tersedia
try {
  require('node:sqlite');
  line(true, 'node:sqlite', 'tersedia');
} catch (err) {
  problems.push(`node:sqlite tidak tersedia (${err.message}); butuh Node 22.5+`);
  line(false, 'node:sqlite', err.message);
}

// 3. Folder data bisa ditulisi
const { DB_PATH } = require('./db');
const UPLOAD_DIR = process.env.UPLOAD_DIR
  ? (path.isAbsolute(process.env.UPLOAD_DIR)
    ? process.env.UPLOAD_DIR
    : path.join(__dirname, '..', process.env.UPLOAD_DIR))
  : path.join(__dirname, 'data', 'uploads');

for (const dir of [path.dirname(DB_PATH), UPLOAD_DIR]) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.doctor-${process.pid}`);
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
    line(true, `tulis ${dir}`, 'bisa');
  } catch (err) {
    problems.push(`Folder ${dir} tidak bisa ditulisi (${err.code || err.message})`);
    line(false, `tulis ${dir}`, err.code || err.message);
  }
}

// 4. Database terbuka dan skema ada
try {
  const { db } = require('./db');
  const tables = db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='table'").get();
  line(true, `database ${DB_PATH}`, `${tables.n} tabel`);
  if (tables.n < 20) notes.push('Skema belum lengkap; jalankan migrasi (server start sudah otomatis)');
  const admins = db.prepare('SELECT count(*) AS n FROM auth_users').get();
  if (admins.n === 0) notes.push('Belum ada akun; jalankan: node server/db/create-admin.js');
  line(true, 'akun terdaftar', String(admins.n));
} catch (err) {
  problems.push(`Database tidak bisa dibuka: ${err.message}`);
  line(false, 'database', err.code || err.message);
}

console.log('');
if (notes.length) {
  console.log('Catatan:');
  notes.forEach(n => console.log(`  - ${n}`));
  console.log('');
}

if (problems.length) {
  console.log('MASALAH DITEMUKAN:');
  problems.forEach(p => console.log(`  - ${p}`));
  console.log('');
  console.log('Perbaikan paling umum di Dokploy:');
  console.log('  1. Tab Environment: pastikan JWT_SECRET (32+ karakter) terisi.');
  console.log('  2. Tab Mounts: volume dipasang di /data, dan image menjalankan');
  console.log('     docker-entrypoint.sh yang memperbaiki kepemilikan /data.');
  console.log('  3. Setelah mengubah env/volume, klik Deploy ulang.');
  process.exit(1);
}

console.log('Semua pemeriksaan lulus. Container siap melayani.');
