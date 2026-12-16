/**
 * Cek pesan diagnostik saat penyimpanan tidak bisa dipakai.
 * DB_PATH diarahkan ke sebuah folder (bukan file) agar SQLite gagal membuka.
 */
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');

const ROOT = path.join(__dirname, '..', '..');
const badPath = path.join(ROOT, 'docs'); // folder, bukan file database

const child = spawn(process.execPath, ['server/server.js'], {
  cwd: ROOT,
  env: {
    ...process.env,
    NODE_ENV: 'production',
    PORT: '3999',
    JWT_SECRET: 'x'.repeat(32),
    DB_PATH: badPath,
    UPLOAD_DIR: path.join(ROOT, 'server', 'data', 'uploads'),
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let out = '';
child.stdout.on('data', d => { out += d; });
child.stderr.on('data', d => { out += d; });

child.on('exit', code => {
  const hasHint = out.includes('Database tidak bisa dibuka') || out.includes('gagal menyiapkan penyimpanan');
  const hasPath = out.includes(badPath) || out.includes('DB_PATH');
  console.log(out.trim());
  console.log('');
  if (code === 1 && hasHint && hasPath) {
    console.log('OK: server berhenti dengan pesan diagnostik yang jelas');
    process.exit(0);
  }
  console.error(`GAGAL: exit=${code} hint=${hasHint} path=${hasPath}`);
  process.exit(1);
});

setTimeout(() => {
  child.kill();
  console.error('GAGAL: server tidak berhenti dalam 10s');
  process.exit(1);
}, 10000);
