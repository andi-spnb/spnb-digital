/**
 * Uji bootstrap admin otomatis.
 * Menyalakan server pada database kosong sementara, lalu login memakai
 * kredensial dari environment. Membuktikan deployment baru bisa langsung
 * dipakai tanpa `docker exec`.
 */
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const ROOT = path.join(__dirname, '..', '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spnb-admin-'));
const PORT = 4111;
const EMAIL = 'admin@spnbdigital.id';
const PASSWORD = 'Rahasia-Uji-2026!';

let pass = 0;
let fail = 0;
function ok(label) { pass++; console.log(`✅ ${label}`); }
function bad(label, detail) { fail++; console.error(`❌ ${label}${detail ? ' -> ' + detail : ''}`); }

(async () => {
  const child = spawn(process.execPath, ['server/server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(PORT),
      JWT_SECRET: 'uji-secret-0123456789abcdef01234567',
      DB_PATH: path.join(tmp, 'spnb.sqlite'),
      UPLOAD_DIR: path.join(tmp, 'uploads'),
      ADMIN_EMAIL: EMAIL,
      ADMIN_PASSWORD: PASSWORD,
      ADMIN_NAME: 'Administrator',
      ADMIN_FORCE_PASSWORD: 'false',
      PUBLIC_URL: `http://127.0.0.1:${PORT}`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let log = '';
  child.stdout.on('data', d => { log += d; });
  child.stderr.on('data', d => { log += d; });

  const base = `http://127.0.0.1:${PORT}`;
  const ready = async () => {
    for (let i = 0; i < 80; i++) {
      try {
        const r = await fetch(`${base}/api/health`);
        if (r.ok) return true;
      } catch { /* belum siap */ }
      await new Promise(r => setTimeout(r, 250));
    }
    return false;
  };

  try {
    if (!await ready()) {
      bad('Server tidak bangun', log.slice(-400));
      throw new Error('server mati');
    }

    if (log.includes('Akun admin dibuat otomatis')) ok('Admin dibuat otomatis saat start');
    else bad('Tidak ada log pembuatan admin', log.slice(-300));

    const login = await fetch(`${base}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
    });
    const session = await login.json();
    if (login.status === 200 && session.access_token) ok('Login admin baru berhasil (200 + access_token)');
    else bad('Login gagal', `${login.status} ${JSON.stringify(session).slice(0, 200)}`);

    // Password salah harus tetap ditolak
    const wrong = await fetch(`${base}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: EMAIL, password: PASSWORD + 'x' }),
    });
    if (wrong.status === 400) ok('Password salah ditolak (400)');
    else bad('Password salah tidak ditolak', String(wrong.status));

    // Restart: akun tidak boleh terbuat ulang / duplikat
    child.kill();
    await new Promise(r => setTimeout(r, 700));

    const child2 = spawn(process.execPath, ['server/server.js'], {
      cwd: ROOT,
      env: {
        ...process.env,
        NODE_ENV: 'production',
        PORT: String(PORT + 1),
        JWT_SECRET: 'uji-secret-0123456789abcdef01234567',
        DB_PATH: path.join(tmp, 'spnb.sqlite'),
        UPLOAD_DIR: path.join(tmp, 'uploads'),
        ADMIN_EMAIL: EMAIL,
        ADMIN_PASSWORD: PASSWORD,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let log2 = '';
    child2.stdout.on('data', d => { log2 += d; });
    child2.stderr.on('data', d => { log2 += d; });

    const base2 = `http://127.0.0.1:${PORT + 1}`;
    let up = false;
    for (let i = 0; i < 80; i++) {
      try {
        const r = await fetch(`${base2}/api/health`);
        if (r.ok) { up = true; break; }
      } catch { /* belum siap */ }
      await new Promise(r => setTimeout(r, 250));
    }
    if (up) ok('Server bisa start ulang dengan database yang sudah ada');
    else bad('Server gagal start ulang', log2.slice(-300));

    if (!log2.includes('Akun admin dibuat otomatis')) ok('Restart tidak membuat admin duplikat');
    else bad('Restart membuat admin lagi');

    const login2 = await fetch(`${base2}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
    });
    if (login2.status === 200) ok('Password tetap sama setelah restart');
    else bad('Password berubah setelah restart', String(login2.status));

    child2.kill();
    await new Promise(r => setTimeout(r, 600));
  } catch (err) {
    bad('Uji berhenti', err.message);
  } finally {
    try { child.kill(); } catch { /* sudah mati */ }
    // Windows kadang masih mengunci file SQLite sesaat setelah proses mati;
    // pembersihan gagal tidak boleh membuat uji dianggap gagal.
    for (let i = 0; i < 5; i++) {
      try {
        fs.rmSync(tmp, { recursive: true, force: true });
        break;
      } catch {
        await new Promise(r => setTimeout(r, 300));
      }
    }
  }

  console.log('');
  console.log('='.repeat(52));
  if (fail === 0) {
    console.log(`✅ SEMUA ${pass} PENGUJIAN BOOTSTRAP ADMIN LULUS`);
    process.exit(0);
  }
  console.error(`❌ ${fail} GAGAL, ${pass} LULUS`);
  process.exit(1);
})();
