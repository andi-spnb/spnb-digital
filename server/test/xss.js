/**
 * server/test/xss.js - Pastikan data berbahaya tidak lolos ke HTML profil.
 *
 * Membuat usaha dengan nama/deskripsi/label berisi payload, lalu memanggil
 * renderProfilePage() dengan data itu memakai fungsi asli dari js/.
 */

require('../config');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..', '..');

// Muat hanya helper + profil ke dalam sandbox, dengan stub minimal.
const sandbox = {
  console: { log() {}, warn() {}, error() {} },
  window: {},
  document: { addEventListener() {}, getElementById: () => null },
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  setTimeout,
  clearTimeout,
  crypto: { randomUUID: () => '00000000-0000-4000-8000-000000000000' },
};

vm.createContext(sandbox);

for (const file of ['js/helpers.js', 'js/ui.js', 'js/pages-profile.js']) {
  const code = fs.readFileSync(path.join(ROOT, file), 'utf8');
  vm.runInContext(code, sandbox, { filename: file });
}

// Nilai yang dibutuhkan fungsi tapi tidak ada di file yang dimuat.
vm.runInContext(`
  if (typeof adjustColor !== 'function') {
    function adjustColor(hex, percent) { return hex; }
  }
`, sandbox);

const business = {
  id: '11111111-1111-4111-8111-111111111111',
  name: '<img src=x onerror=alert(1)>Warung',
  description: 'Deskripsi <script>alert("xss")</script> jahat',
  address: 'Jl. <b>Bold</b> & "kutip"',
  theme_color: '#0878F9',
  logo_url: 'javascript:alert(1)',
  cover_url: "x' onload='alert(1)",
  google_review_url: 'javascript:alert(2)',
  google_maps_url: 'https://maps.google.com/?q=test',
  whatsapp_e164: '+62811; alert(1)',
  profile_links: [
    {
      id: '22222222-2222-4222-8222-222222222222',
      link_type: 'website',
      label: '<svg onload=alert(3)>Situs',
      destination_url: 'javascript:alert(4)',
      sort_order: 1,
    },
    {
      id: '33333333-3333-4333-8333-333333333333',
      link_type: 'instagram',
      label: 'Instagram Resmi',
      destination_url: 'https://instagram.com/warung',
      sort_order: 2,
    },
  ],
};

let html = '';
try {
  html = sandbox.renderProfilePage(business);
} catch (err) {
  console.log('❌ renderProfilePage melempar error:', err.message);
  process.exit(1);
}

let pass = 0;
let fail = 0;
function check(label, condition) {
  if (condition) { pass += 1; console.log(`✅ ${label}`); }
  else { fail += 1; console.log(`❌ ${label}`); }
}

console.log('\n🔒 Uji XSS pada halaman profil publik\n');

check('Nama usaha di-escape', !html.includes('<img src=x onerror'));
check('Teks "<img src=x onerror" muncul sebagai entitas', html.includes('&lt;img src=x onerror'));
check('Deskripsi di-escape', !html.includes('<script>alert("xss")</script>'));
check('Alamat di-escape', !html.includes('<b>Bold</b>'));
check('Label link di-escape', !html.includes('<svg onload=alert(3)>'));
check('Tidak ada href javascript:', !/href="javascript:/i.test(html));
check('Tidak ada src javascript:', !/src="javascript:/i.test(html));
// Teks "onerror=" boleh muncul sebagai teks ter-escape; yang dilarang adalah
// atribut event di dalam tag HTML sungguhan.
const rawTagEvents = /<\s*[a-zA-Z][^>]*\son[a-z]+\s*=/i;
check('Tidak ada atribut event (onerror/onload) di tag', !rawTagEvents.test(html));
check('Logo URL tidak aman dibuang (fallback inisial)', !html.includes('javascript:alert(1)'));
check('Cover URL tidak aman dibuang', !html.includes("onload='alert(1)"));

// Payload aman harus tetap muncul
check('Tautan WhatsApp hanya angka', html.includes('https://wa.me/62811'));
check('Tautan Instagram asli tetap ada', html.includes('https://instagram.com/warung'));
check('Tautan Google Maps asli tetap ada', html.includes('https://maps.google.com/?q=test'));
check('Warna tema valid dipakai', html.includes('#0878F9'));

console.log('\n' + '='.repeat(52));
if (fail === 0) console.log(`✅ SEMUA ${pass} PENGUJIAN XSS LULUS`);
else console.log(`⛔ ${fail} gagal, ${pass} lulus`);
process.exit(fail === 0 ? 0 : 1);
