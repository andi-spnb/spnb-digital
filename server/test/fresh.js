/**
 * server/test/fresh.js - Uji kondisi "deploy pertama kali".
 *
 * Membuat database baru di folder sementara, menjalankan migrasi,
 * membuat admin, lalu menjalankan server di port terpisah untuk
 * memastikan tidak ada ketergantungan pada data lama.
 */

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

require('../config');

const ROOT = path.join(__dirname, '..', '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'spnb-fresh-'));
const DB = path.join(TMP, 'spnb.sqlite');
const UPLOAD = path.join(TMP, 'uploads');
const PORT = 3700 + Math.floor(Math.random() * 200);
const BASE = `http://localhost:${PORT}`;

const env = {
  ...process.env,
  DB_PATH: DB,
  UPLOAD_DIR: UPLOAD,
  PORT: String(PORT),
  NODE_ENV: 'production',
  JWT_SECRET: 'fresh-secret-0123456789abcdef012345',
  ADMIN_EMAIL: 'admin@spnbdigital.id',
  ADMIN_PASSWORD: 'AdminRahasia2026',
  PUBLIC_URL: BASE,
};

let pass = 0;
let fail = 0;
const failures = [];
function ok(l, d = '') { pass += 1; console.log(`✅ ${l}${d ? ` — ${d}` : ''}`); }
function bad(l, d = '') { fail += 1; failures.push(l); console.log(`❌ ${l}${d ? ` — ${d}` : ''}`); }

function run(file, args = []) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [file, ...args], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { out += d; });
    child.on('exit', code => resolve({ code, out }));
  });
}

async function waitForServer() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return true;
    } catch { /* belum */ }
    await new Promise(r => setTimeout(r, 250));
  }
  return false;
}

async function main() {
  console.log(`\n🌱 Uji deploy dari nol (DB kosong)\n   ${DB}\n`);

  // 1. Database belum ada
  fs.existsSync(DB) ? bad('DB seharusnya belum ada') : ok('Belum ada database');

  // 2. Migrasi
  let r = await run('server/db/migrate.js');
  r.code === 0 ? ok('Migrasi berhasil') : bad('Migrasi', r.out.slice(-400));
  fs.existsSync(DB) ? ok('File database terbentuk', `${(fs.statSync(DB).size / 1024).toFixed(0)} KB`) : bad('Database tidak dibuat');

  // 3. Migrasi ulang harus aman
  r = await run('server/db/migrate.js');
  r.code === 0 ? ok('Migrasi ulang aman (idempotent)') : bad('Migrasi ulang', r.out.slice(-300));

  // 4. Admin pertama
  r = await run('server/db/create-admin.js');
  r.code === 0 && /Admin dibuat/.test(r.out) ? ok('Admin pertama dibuat') : bad('Buat admin', r.out.slice(-300));

  // 5. Admin kedua kali harus menolak ubah password tanpa flag
  r = await run('server/db/create-admin.js');
  r.code === 0 && /sudah ada/.test(r.out) ? ok('Buat admin ulang tidak menimpa password') : bad('Admin ulang', r.out.slice(-300));

  // 6. Production tanpa JWT_SECRET harus menolak start
  const badEnvChild = spawn(process.execPath, ['server/server.js'], {
    cwd: ROOT,
    env: { ...env, JWT_SECRET: '', DB_PATH: path.join(TMP, 'lain.sqlite') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exitCode = await new Promise(resolve => {
    const t = setTimeout(() => { badEnvChild.kill(); resolve('timeout'); }, 12000);
    badEnvChild.on('exit', c => { clearTimeout(t); resolve(c); });
  });
  exitCode === 1 ? ok('Production tanpa JWT_SECRET menolak start') : bad('Validasi JWT_SECRET', String(exitCode));

  // 7. Server jalan
  const server = spawn(process.execPath, ['server/server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const up = await waitForServer();
  up ? ok('Server siap di port uji') : bad('Server tidak bangun');

  try {
    if (up) {
      // 8. Login admin yang baru dibuat
      let res = await fetch(`${BASE}/auth/v1/token?grant_type=password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'admin@spnbdigital.id', password: 'AdminRahasia2026' }),
      });
      const body = await res.json();
      res.ok && body.access_token ? ok('Login admin pertama berhasil') : bad('Login admin', JSON.stringify(body).slice(0, 200));

      // 9. Database benar-benar kosong (tidak ada data demo)
      res = await fetch(`${BASE}/rest/v1/cards`, { headers: { Authorization: `Bearer ${body.access_token}` } });
      const cards = await res.json();
      Array.isArray(cards) && cards.length === 0 ? ok('Tidak ada data demo yang tersisa') : bad('Data awal tidak kosong', JSON.stringify(cards).slice(0, 120));

      res = await fetch(`${BASE}/rest/v1/businesses`, { headers: { Authorization: `Bearer ${body.access_token}` } });
      const biz = await res.json();
      Array.isArray(biz) && biz.length === 0 ? ok('Tidak ada usaha dummy') : bad('Usaha awal', JSON.stringify(biz).slice(0, 120));

      // 10. Halaman frontend tersaji
      res = await fetch(`${BASE}/`);
      const html = await res.text();
      res.ok && /supabase-config\.js/.test(html) ? ok('index.html tersaji') : bad('index.html', String(res.status));
      html.includes('js/supabase-shim.js') ? ok('Shim dirujuk dengan path relatif') : bad('Path shim');

      // 11. Upload folder dibuat otomatis
      fs.existsSync(UPLOAD) ? ok('Folder upload dibuat otomatis') : bad('Folder upload tidak ada');

      // 12. SPA fallback
      res = await fetch(`${BASE}/rute/yang/tidak/ada`);
      res.ok ? ok('SPA fallback mengembalikan index.html') : bad('SPA fallback', String(res.status));
    }
  } finally {
    server.kill();
  }

  console.log('\n' + '='.repeat(52));
  if (fail === 0) console.log(`✅ SEMUA ${pass} PENGUJIAN DEPLOY BARU LULUS`);
  else { console.log(`⛔ ${fail} gagal, ${pass} lulus`); console.log('   Gagal:', failures.join(', ')); }

  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* terkunci */ }
  process.exit(fail === 0 ? 0 : 1);
}

main().catch(e => { console.error('❌', e.stack || e.message); process.exit(1); });
