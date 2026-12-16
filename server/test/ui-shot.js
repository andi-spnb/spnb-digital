/**
 * server/test/ui-shot.js - Ambil screenshot halaman setelah login.
 * Dipakai untuk verifikasi visual manual.
 *
 * Pemakaian: node server/test/ui-shot.js [baseUrl] [outDir]
 */

require('../config');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const BASE = process.argv[2] || 'http://localhost:3100';
const OUT = process.argv[3] || path.join(os.tmpdir(), 'spnb-shots');
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@spnbdigital.id';
const ADMIN_PASS = process.env.ADMIN_PASSWORD || 'AdminRahasia2026';

fs.mkdirSync(OUT, { recursive: true });

const sleep = ms => new Promise(r => setTimeout(r, ms));

function findBrowser() {
  for (const p of [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  ]) if (fs.existsSync(p)) return p;
  return null;
}

class CDP {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map();
    ws.addEventListener('message', ev => {
      const m = JSON.parse(ev.data);
      if (m.id && this.pending.has(m.id)) {
        const { resolve, reject } = this.pending.get(m.id);
        this.pending.delete(m.id);
        m.error ? reject(new Error(m.error.message)) : resolve(m.result);
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => { if (this.pending.delete(id)) reject(new Error(`timeout ${method}`)); }, 30000);
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'eval error');
    return r.result.value;
  }
  async shoot(file) {
    const r = await this.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
  }
}

async function main() {
  const browserPath = findBrowser();
  if (!browserPath) { console.log('Chrome tidak ada'); process.exit(0); }

  const port = 9800 + Math.floor(Math.random() * 150);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'spnb-shot-'));
  const chrome = spawn(browserPath, [
    '--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
    '--no-first-run', '--disable-gpu', '--no-sandbox', '--hide-scrollbars',
    '--window-size=1440,900', 'about:blank',
  ], { stdio: 'ignore' });

  try {
    let wsUrl = null;
    for (let i = 0; i < 80 && !wsUrl; i++) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
        wsUrl = list.find(t => t.type === 'page')?.webSocketDebuggerUrl || null;
      } catch { /* belum */ }
      if (!wsUrl) await sleep(250);
    }
    const ws = new WebSocket(wsUrl);
    await new Promise((res, rej) => {
      ws.addEventListener('open', res, { once: true });
      ws.addEventListener('error', rej, { once: true });
    });
    const cdp = new CDP(ws);
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1440, height: 900, deviceScaleFactor: 1, mobile: false,
    });

    // Login page
    await cdp.send('Page.navigate', { url: `${BASE}/#/login` });
    await sleep(3000);
    await cdp.shoot(path.join(OUT, '1-login.png'));

    // Login
    await cdp.eval(`(() => {
      const e = document.getElementById('loginEmail'), p = document.getElementById('loginPassword');
      e.value = ${JSON.stringify(ADMIN_EMAIL)}; p.value = ${JSON.stringify(ADMIN_PASS)};
      e.dispatchEvent(new Event('input', { bubbles: true }));
      p.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('.login-form').requestSubmit();
      return true;
    })()`);
    await sleep(4500);
    await cdp.shoot(path.join(OUT, '2-admin.png'));

    const text = await cdp.eval('document.body.innerText');
    console.log('--- TEKS DASHBOARD ADMIN ---');
    console.log(text.slice(0, 1200));

    // Mobile login
    await cdp.eval(`(async () => { await supabaseClient.auth.signOut(); return true; })()`);
    await sleep(1000);
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 390, height: 844, deviceScaleFactor: 2, mobile: true,
    });
    await cdp.send('Page.navigate', { url: `${BASE}/#/login` });
    await sleep(2500);
    await cdp.shoot(path.join(OUT, '3-login-mobile.png'));

    // Public profile
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 390, height: 844, deviceScaleFactor: 2, mobile: true,
    });
    await cdp.send('Page.navigate', { url: `${BASE}/#/` });
    await sleep(2500);
    await cdp.shoot(path.join(OUT, '4-beranda-mobile.png'));

    console.log('\nScreenshot disimpan di:', OUT);
  } finally {
    chrome.kill();
    await sleep(300);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* kunci */ }
  }
  process.exit(0);
}

main().catch(e => { console.error(e.message); process.exit(1); });
