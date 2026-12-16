/**
 * server/test/run-all.js - Jalankan semua test dalam satu perintah.
 *
 * Menyalakan server sementara di port acak, menjalankan suite,
 * lalu mematikannya. Tidak butuh server yang sudah hidup.
 */

const { spawn } = require('node:child_process');
const path = require('node:path');

require('../config');

const PORT = 3987 + Math.floor(Math.random() * 100);
const BASE = `http://localhost:${PORT}`;
const ROOT = path.join(__dirname, '..', '..');

const suites = [
  'server/test/fresh.js',
  'server/test/e2e.js',
  'server/test/flow.js',
  'server/test/queries.js',
  'server/test/shim.js',
  'server/test/xss.js',
  'server/test/storage-fail.js',
  'server/test/admin-bootstrap.js',
];

function startServer() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['server/server.js'], {
      cwd: ROOT,
      env: { ...process.env, PORT: String(PORT), NODE_ENV: 'test' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { out += d; });

    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('Server tidak bangun dalam 15s.\n' + out));
    }, 15000);

    const probe = async () => {
      for (let i = 0; i < 60; i++) {
        try {
          const r = await fetch(`${BASE}/api/health`);
          if (r.ok) {
            clearTimeout(timer);
            return resolve(child);
          }
        } catch { /* belum siap */ }
        await new Promise(r => setTimeout(r, 250));
      }
      clearTimeout(timer);
      child.kill();
      reject(new Error('Server tidak merespon.\n' + out));
    };
    probe();
  });
}

function runSuite(file) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [file], {
      cwd: ROOT,
      env: { ...process.env, E2E_BASE: BASE },
      stdio: ['ignore', 'inherit', 'inherit'],
    });
    child.on('exit', code => resolve(code === 0));
  });
}

async function main() {
  console.log('🚀 Menjalankan server uji sementara...');
  const server = await startServer();
  console.log(`   Siap di ${BASE}\n`);

  let failed = [];
  try {
    for (const suite of suites) {
      const good = await runSuite(suite);
      if (!good) failed.push(path.basename(suite));
    }
  } finally {
    server.kill();
  }

  console.log('\n' + '='.repeat(52));
  if (failed.length === 0) {
    console.log(`✅ SEMUA ${suites.length} SUITE LULUS`);
  } else {
    console.log(`⛔ Suite gagal: ${failed.join(', ')}`);
    process.exit(1);
  }
}

main().catch(err => {
  console.error('❌', err.message);
  process.exit(1);
});
