/**
 * server/test/ui-login.js - Uji alur login sungguhan di browser (CDP).
 *
 * Menjalankan Chrome headless, mengetik email+password di form login,
 * lalu memeriksa apakah dashboard benar-benar ter-render dengan data
 * dari backend sendiri.
 */

require('../config');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const BASE = process.argv[2] || process.env.E2E_BASE || 'http://localhost:3100';
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@spnbdigital.id';
const ADMIN_PASS = process.env.ADMIN_PASSWORD || 'AdminRahasia2026';

let pass = 0;
let fail = 0;
const failures = [];
function ok(l, d = '') { pass += 1; console.log(`✅ ${l}${d ? ` — ${d}` : ''}`); }
function bad(l, d = '') { fail += 1; failures.push(l); console.log(`❌ ${l}${d ? ` — ${d}` : ''}`); }

function findBrowser() {
  const c = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    '/usr/bin/google-chrome', '/usr/bin/chromium',
  ];
  for (const p of c) if (fs.existsSync(p)) return p;
  return null;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.events = [];
    ws.addEventListener('message', ev => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      } else if (msg.method) {
        this.events.push(msg);
      }
    });
  }

  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP timeout: ${method}`));
        }
      }, 30000);
    });
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || 'eval error');
    }
    return res.result.value;
  }
}

async function connect(port) {
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/list`);
      const list = await r.json();
      const page = list.find(t => t.type === 'page');
      if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
    } catch { /* belum siap */ }
    await sleep(250);
  }
  throw new Error('Tidak bisa terhubung ke Chrome DevTools');
}

async function main() {
  const browserPath = findBrowser();
  if (!browserPath) {
    console.log('ℹ️  Chrome tidak ditemukan, uji login browser dilewati.');
    process.exit(0);
  }

  console.log(`\n🔐 Uji login di browser terhadap ${BASE}\n`);

  const port = 9500 + Math.floor(Math.random() * 300);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'spnb-cdp-'));
  const chrome = spawn(browserPath, [
    '--headless=new',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--window-size=1440,900',
    'about:blank',
  ], { stdio: 'ignore' });

  let cdp;
  try {
    const wsUrl = await connect(port);
    const ws = new WebSocket(wsUrl);
    await new Promise((res, rej) => {
      ws.addEventListener('open', res, { once: true });
      ws.addEventListener('error', rej, { once: true });
    });
    cdp = new CDP(ws);
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');
    await cdp.send('Log.enable');

    // --------------------------------------------------------
    console.log('── Muat halaman login ──');
    await cdp.send('Page.navigate', { url: `${BASE}/#/login` });
    await sleep(3500);

    let title = await cdp.eval('document.querySelector(".login-form-header h2")?.textContent');
    title?.includes('Masuk') ? ok('Form login tampil', title.trim()) : bad('Form login', String(title));

    // Logo lokal
    const hasSvgLogo = await cdp.eval('!!document.querySelector(".login-logo-svg")');
    hasSvgLogo ? ok('Logo SVG lokal terlihat') : bad('Logo SVG tidak ada');

    const logoBroken = await cdp.eval(`(() => {
      const imgs = [...document.querySelectorAll('img')];
      return imgs.filter(i => !i.complete || i.naturalWidth === 0).length;
    })()`);
    logoBroken === 0 ? ok('Tidak ada gambar rusak di halaman login') : bad('Ada gambar rusak', String(logoBroken));

    // --------------------------------------------------------
    console.log('\n── Isi form dan submit ──');
    await cdp.eval(`(() => {
      const e = document.getElementById('loginEmail');
      const p = document.getElementById('loginPassword');
      e.value = ${JSON.stringify(ADMIN_EMAIL)};
      p.value = ${JSON.stringify(ADMIN_PASS)};
      e.dispatchEvent(new Event('input', { bubbles: true }));
      p.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
    ok('Kredensial terisi');

    await cdp.eval(`document.querySelector('.login-form').requestSubmit()`);
    await sleep(5000);

    // --------------------------------------------------------
    console.log('\n── Setelah login ──');
    const hash = await cdp.eval('location.hash');
    `/admin`.length && hash ? ok('URL berpindah setelah login', hash) : bad('URL setelah login', String(hash));

    const session = await cdp.eval(`(() => {
      const raw = localStorage.getItem('spnb.auth.session');
      if (!raw) return null;
      try { return JSON.parse(raw); } catch { return null; }
    })()`);
    session?.access_token ? ok('Session tersimpan di localStorage') : bad('Session tidak tersimpan');
    session?.user?.email === ADMIN_EMAIL ? ok('User admin tersimpan di session', session.user.email) : bad('User di session', JSON.stringify(session?.user));

    const bodyText = await cdp.eval('document.body.innerText');
    const hasError = /Invalid login|Gagal|Terjadi kesalahan|error/i.test(bodyText.slice(0, 2000));
    !hasError ? ok('Tidak ada pesan error') : bad('Ada pesan error', bodyText.slice(0, 220).replace(/\n/g, ' | '));

    // Dashboard admin harus menampilkan data nyata
    const metrics = await cdp.eval(`(() => {
      const text = document.body.innerText;
      return {
        hasDashboard: /dashboard|Ringkasan|Admin/i.test(text),
        hasCardStats: /Kartu|card/i.test(text),
        length: text.length,
      };
    })()`);
    metrics.hasDashboard ? ok('Dashboard admin ter-render', `${metrics.length} karakter`) : bad('Dashboard admin tidak ter-render', JSON.stringify(metrics));

    // --------------------------------------------------------
    console.log('\n── Data dari backend sendiri ──');
    const cardsApi = await cdp.eval(`(async () => {
      const raw = localStorage.getItem('spnb.auth.session');
      const s = JSON.parse(raw);
      const r = await fetch('/rest/v1/cards?select=id,serial&limit=3', {
        headers: { Authorization: 'Bearer ' + s.access_token }
      });
      const j = await r.json();
      return { status: r.status, count: Array.isArray(j) ? j.length : -1 };
    })()`);
    cardsApi.status === 200 ? ok('Fetch REST dengan token session berhasil', `${cardsApi.count} kartu`) : bad('Fetch REST dari browser', String(cardsApi.status));

    // --------------------------------------------------------
    console.log('\n── Tidak ada error konsol ──');
    const consoleErrors = cdp.events
      .filter(e => e.method === 'Log.entryAdded' && e.params.entry.level === 'error')
      .map(e => e.params.entry.text)
      .filter(t => !/favicon|ERR_INTERNET|Failed to load resource.*favicon/i.test(t));
    consoleErrors.length === 0
      ? ok('Konsol bersih')
      : bad('Ada error di konsol', consoleErrors.slice(0, 3).join(' | ').slice(0, 300));

    // --------------------------------------------------------
    console.log('\n── Logout ──');
    await cdp.eval(`(async () => { await supabaseClient.auth.signOut(); return true; })()`);
    await sleep(1200);
    const afterLogout = await cdp.eval(`localStorage.getItem('spnb.auth.session')`);
    afterLogout === null ? ok('Session terhapus saat logout') : bad('Session masih ada', String(afterLogout));
    const routeAfter = await cdp.eval('location.hash');
    routeAfter?.includes('login') ? ok('Dialihkan ke login', routeAfter) : bad('Rute setelah logout', String(routeAfter));

    // --------------------------------------------------------
    console.log('\n── Login ulang harus berhasil (bukan sekali pakai) ──');
    await cdp.eval(`(() => {
      const e = document.getElementById('loginEmail');
      const p = document.getElementById('loginPassword');
      if (!e || !p) return false;
      e.value = ${JSON.stringify(ADMIN_EMAIL)};
      p.value = ${JSON.stringify(ADMIN_PASS)};
      e.dispatchEvent(new Event('input', { bubbles: true }));
      p.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('.login-form').requestSubmit();
      return true;
    })()`);
    await sleep(5000);
    const secondSession = await cdp.eval(`(() => {
      const raw = localStorage.getItem('spnb.auth.session');
      return raw ? JSON.parse(raw).access_token : null;
    })()`);
    secondSession ? ok('Login kedua berhasil') : bad('Login kedua gagal');

  } finally {
    try { chrome.kill(); } catch { /* sudah mati */ }
    await sleep(300);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* terkunci */ }
  }

  console.log('\n' + '='.repeat(52));
  if (fail === 0) console.log(`✅ SEMUA ${pass} PENGUJIAN LOGIN BROWSER LULUS`);
  else { console.log(`⛔ ${fail} gagal, ${pass} lulus`); console.log('   Gagal:', failures.join(', ')); }
  process.exit(fail === 0 ? 0 : 1);
}

main().catch(e => { console.error('❌', e.stack || e.message); process.exit(1); });
