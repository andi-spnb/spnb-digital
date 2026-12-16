/**
 * server/test/ui.js - Uji UI sungguhan dengan headless Chrome.
 *
 * Menjalankan aplikasi seperti browser biasa: memuat index.html,
 * membiarkan seluruh JS berjalan, lalu memeriksa DOM hasil render.
 *
 * Butuh Chrome/Edge terpasang. Melewati diri sendiri bila tidak ada.
 */

require('../config');
const { spawnSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const BASE = process.argv[2] || process.env.E2E_BASE || 'http://localhost:3100';

function findBrowser() {
  const candidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
  for (const c of candidates) if (fs.existsSync(c)) return c;
  return null;
}

let pass = 0;
let fail = 0;
const failures = [];
function ok(l, d = '') { pass += 1; console.log(`✅ ${l}${d ? ` — ${d}` : ''}`); }
function bad(l, d = '') { fail += 1; failures.push(l); console.log(`❌ ${l}${d ? ` — ${d}` : ''}`); }

async function req(pathname, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body !== undefined && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  const resp = await fetch(BASE + pathname, { ...options, headers });
  const text = await resp.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { status: resp.status, body };
}

/** Render satu URL dengan Chrome dan kembalikan DOM akhir. */
function dumpDom(browser, url) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'spnb-chrome-'));
  const args = [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--hide-scrollbars',
    '--virtual-time-budget=6000',
    `--user-data-dir=${profile}`,
    '--dump-dom',
    url,
  ];
  const result = spawnSync(browser, args, { encoding: 'utf8', timeout: 90000, maxBuffer: 32 * 1024 * 1024 });
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* abaikan */ }
  return { dom: result.stdout || '', stderr: result.stderr || '' };
}

const stamp = Date.now();

async function main() {
  const browser = findBrowser();
  if (!browser) {
    console.log('ℹ️  Chrome/Edge tidak ditemukan, uji UI dilewati.');
    process.exit(0);
  }
  console.log(`\n🖥️  Uji UI dengan ${path.basename(browser)} terhadap ${BASE}\n`);

  // ----------------------------------------------------------
  console.log('── Halaman login ──');
  let r = dumpDom(browser, `${BASE}/#/login`);
  let dom = r.dom;

  dom.length > 500 ? ok('Halaman login ter-render') : bad('Halaman login kosong', `${dom.length} byte`);

  // Library Supabase dari CDN tidak boleh dimuat lagi
  !dom.includes('unpkg.com/@supabase') ? ok('CDN supabase-js tidak dipakai lagi') : bad('Masih memuat CDN supabase');
  dom.includes('js/supabase-shim.js') ? ok('Shim lokal dimuat') : bad('Shim tidak dimuat');

  // Logo login harus elemen lokal, bukan gambar remote yang mati
  !dom.includes('spnbdigital.id/assets/img/1.png') ? ok('Logo remote yang rusak sudah dibuang') : bad('Logo remote masih ada');
  /login-logo-svg/.test(dom) ? ok('Logo login dirender sebagai SVG lokal') : bad('Logo login tidak tampil', 'login-logo-svg tidak ada');
  /login-logo-word/.test(dom) ? ok('Teks brand "SPNB Digital" tampil') : bad('Teks brand tidak tampil');

  /Masuk ke Dashboard/.test(dom) ? ok('Form login tampil') : bad('Form login');
  /loginEmail/.test(dom) && /loginPassword/.test(dom) ? ok('Field email & password ada') : bad('Field login tidak lengkap');

  // Tidak ada error JS yang membuat halaman kosong
  !/ReferenceError|is not defined/.test(dom) ? ok('Tidak ada ReferenceError di DOM') : bad('DOM memuat ReferenceError');

  // ----------------------------------------------------------
  console.log('\n── Halaman beranda publik ──');
  r = dumpDom(browser, `${BASE}/#/`);
  dom = r.dom;
  dom.length > 500 ? ok('Beranda ter-render') : bad('Beranda kosong');
  /SPNB/i.test(dom) ? ok('Konten brand muncul di beranda') : bad('Konten beranda');

  // ----------------------------------------------------------
  console.log('\n── Profil publik dengan data berbahaya ──');
  // Siapkan usaha bernama payload XSS lewat API
  r = await req('/auth/v1/signup', {
    method: 'POST',
    body: JSON.stringify({ email: `ui${stamp}@example.com`, password: 'rahasia12345', data: { display_name: 'UI Tester' } }),
  });
  const token = r.body?.access_token;
  const userId = r.body?.user?.id;

  await req('/rest/v1/rpc/ensure_account_exists', {
    method: 'POST', headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify({ p_user_id: userId, p_display_name: 'UI Tester' }),
  });

  const xssName = '<img src=x onerror=window.__XSS_HIT__=1>Warung';
  r = await req('/rest/v1/businesses?select=*', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, Prefer: 'return=representation' },
    body: JSON.stringify({
      owner_id: userId,
      name: xssName,
      description: 'Deskripsi <script>window.__XSS_HIT__=2</script>uji',
      address: 'Jl. Uji <b>tebal</b>',
      google_review_url: 'https://g.page/r/UI/review',
      whatsapp_e164: '+628123456789',
      theme_color: '#0878F9',
    }),
  });
  const businessId = r.body?.[0]?.id;
  const slug = `ui-test-${stamp}`;
  await req('/rest/v1/business_slugs', {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, Prefer: 'return=representation' },
    body: JSON.stringify({ slug, business_id: businessId, is_current: true }),
  });

  r = dumpDom(browser, `${BASE}/#/p/${slug}`);
  dom = r.dom;

  /profile-page|profile-phone/.test(dom) ? ok('Halaman profil publik ter-render') : bad('Profil publik kosong', `${dom.length} byte`);
  dom.includes('Warung') ? ok('Nama usaha tampil') : bad('Nama usaha tidak tampil');
  /&lt;img src=x onerror/.test(dom)
    ? ok('Payload XSS tampil sebagai teks, bukan HTML')
    : bad('Payload XSS tidak di-escape');
  !/<img src=x onerror/i.test(dom) ? ok('Tidak ada tag img hasil injeksi') : bad('Tag berbahaya ter-render');
  !/window\.__XSS_HIT__/.test(dom.replace(/&[a-z]+;/g, '')) || /&lt;script&gt;/.test(dom)
    ? ok('Script dalam deskripsi di-escape')
    : bad('Script deskripsi lolos');
  /profile-link primary/.test(dom) ? ok('Tombol "Beri Rating di Google" tampil') : bad('Tombol review tidak tampil');
  /wa\.me\/628123456789/.test(dom) ? ok('Tautan WhatsApp benar') : bad('Tautan WhatsApp');
  /#0878F9/i.test(dom) ? ok('Warna tema dari database dipakai') : bad('Warna tema');

  // ----------------------------------------------------------
  console.log('\n── Rute yang dilindungi ──');
  for (const [route, label] of [['#/admin', 'Admin'], ['#/owner', 'Owner'], ['#/reseller', 'Reseller']]) {
    r = dumpDom(browser, `${BASE}/${route}`);
    dom = r.dom;
    // Tanpa login harus diarahkan ke login: tidak boleh ada data dashboard
    const leaked = /Data Reseller|Kelola Kartu|Total Kartu Terjual/.test(dom);
    !leaked ? ok(`${label}: tanpa login tidak menampilkan data`) : bad(`${label}: data bocor tanpa login`);
  }

  // ----------------------------------------------------------
  console.log('\n── Halaman aktivasi ──');
  r = dumpDom(browser, `${BASE}/#/aktivasi?token=KRT-TIDAK-ADA`);
  dom = r.dom;
  /aktivasi|Aktivasi/i.test(dom) ? ok('Halaman aktivasi ter-render') : bad('Halaman aktivasi kosong', `${dom.length} byte`);
  !/ReferenceError/.test(dom) ? ok('Tidak ada ReferenceError di aktivasi') : bad('Error di aktivasi');

  finish();
}

function finish() {
  console.log('\n' + '='.repeat(52));
  if (fail === 0) console.log(`✅ SEMUA ${pass} PENGUJIAN UI LULUS`);
  else { console.log(`⛔ ${fail} gagal, ${pass} lulus`); console.log('   Gagal:', failures.join(', ')); }
  process.exit(fail === 0 ? 0 : 1);
}

main().catch(e => { console.error('❌', e.stack || e.message); process.exit(1); });
