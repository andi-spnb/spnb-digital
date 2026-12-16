/**
 * test/e2e.js - Uji end-to-end backend lewat HTTP.
 * Dijalankan terhadap server yang sudah hidup.
 *
 * Pemakaian: node server/test/e2e.js [baseUrl]
 */

require('../config');

const BASE = process.argv[2] || process.env.E2E_BASE || 'http://localhost:3100';

let pass = 0;
let fail = 0;
const failures = [];

function ok(label, detail = '') {
  pass += 1;
  console.log(`✅ ${label}${detail ? ` — ${detail}` : ''}`);
}

function bad(label, detail = '') {
  fail += 1;
  failures.push(label);
  console.log(`❌ ${label}${detail ? ` — ${detail}` : ''}`);
}

async function req(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  const resp = await fetch(BASE + path, { ...options, headers });
  let body = null;
  const text = await resp.text();
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { status: resp.status, body, headers: resp.headers };
}

async function main() {
  console.log(`\n🧪 E2E test terhadap ${BASE}\n`);

  // ----------------------------------------------------------
  console.log('── Health & statis ──');
  let r = await req('/api/health');
  r.status === 200 && r.body?.status === 'ok' ? ok('GET /api/health') : bad('GET /api/health', `${r.status}`);

  r = await req('/');
  r.status === 200 && String(r.body).includes('SPNB DIGITAL') ? ok('GET / (index.html)') : bad('GET /', `${r.status}`);

  r = await req('/js/supabase-shim.js');
  r.status === 200 && String(r.body).includes('createClient') ? ok('GET /js/supabase-shim.js') : bad('shim tidak tersedia', `${r.status}`);

  // ----------------------------------------------------------
  console.log('\n── Auth ──');
  const adminEmail = process.env.E2E_ADMIN_EMAIL || 'admin@spnbdigital.id';
  const adminPass = process.env.E2E_ADMIN_PASS || process.env.ADMIN_PASSWORD || 'AdminRahasia2026';

  r = await req('/auth/v1/token?grant_type=password', {
    method: 'POST',
    body: JSON.stringify({ email: adminEmail, password: adminPass }),
  });
  if (r.status === 200 && r.body?.access_token) ok('Login admin');
  else { bad('Login admin', `${r.status} ${JSON.stringify(r.body).slice(0, 140)}`); }

  const adminToken = r.body?.access_token;
  const adminRefresh = r.body?.refresh_token;

  r = await req('/auth/v1/token?grant_type=password', {
    method: 'POST',
    body: JSON.stringify({ email: adminEmail, password: 'password-salah' }),
  });
  r.status === 400 ? ok('Login password salah ditolak (400)') : bad('Login password salah', `${r.status}`);

  r = await req('/auth/v1/user', { headers: { Authorization: `Bearer ${adminToken}` } });
  r.status === 200 && r.body?.email === adminEmail ? ok('GET /auth/v1/user') : bad('GET /auth/v1/user', `${r.status}`);

  r = await req('/auth/v1/user');
  r.status === 401 ? ok('GET /auth/v1/user tanpa token -> 401') : bad('auth tanpa token', `${r.status}`);

  // Token palsu
  r = await req('/auth/v1/user', { headers: { Authorization: 'Bearer palsu.palsu' } });
  r.status === 401 ? ok('Token palsu ditolak') : bad('Token palsu', `${r.status}`);

  // Refresh
  r = await req('/auth/v1/token?grant_type=refresh_token', {
    method: 'POST',
    body: JSON.stringify({ refresh_token: adminRefresh }),
  });
  r.status === 200 && r.body?.access_token ? ok('Refresh token') : bad('Refresh token', `${r.status}`);
  const rotatedRefresh = r.body?.refresh_token;

  // Refresh token lama harus mati (rotasi)
  r = await req('/auth/v1/token?grant_type=refresh_token', {
    method: 'POST',
    body: JSON.stringify({ refresh_token: adminRefresh }),
  });
  r.status === 400 ? ok('Refresh token lama tidak bisa dipakai ulang') : bad('Rotasi refresh token', `${r.status}`);

  // ----------------------------------------------------------
  console.log('\n── REST: RLS ──');
  r = await req('/rest/v1/accounts', { headers: { Authorization: `Bearer ${adminToken}` } });
  r.status === 200 && Array.isArray(r.body) && r.body.length >= 1
    ? ok('Admin bisa baca accounts', `${r.body.length} baris`)
    : bad('Admin baca accounts', `${r.status}`);

  r = await req('/rest/v1/accounts');
  if (r.status === 200 && Array.isArray(r.body) && r.body.length === 0) {
    ok('Tanpa login tidak bisa lihat accounts (0 baris)');
  } else {
    bad('RLS accounts untuk anon', `status ${r.status} baris ${Array.isArray(r.body) ? r.body.length : 'n/a'}`);
  }

  r = await req('/rest/v1/cards');
  if (r.status === 200 && Array.isArray(r.body) && r.body.length === 0) {
    ok('Tanpa login tidak bisa lihat cards');
  } else {
    bad('RLS cards untuk anon', `${r.status}`);
  }

  r = await req('/rest/v1/audit_log');
  if (r.status === 200 && Array.isArray(r.body) && r.body.length === 0) {
    ok('Tanpa login tidak bisa lihat audit_log');
  } else {
    bad('RLS audit_log anon', `${r.status}`);
  }

  r = await req('/rest/v1/tabel_tidak_ada');
  r.status === 404 ? ok('Tabel tidak dikenal ditolak (404)') : bad('Tabel tidak dikenal', `${r.status}`);

  // ----------------------------------------------------------
  console.log('\n── REST: relasi bertingkat ──');
  r = await req('/rest/v1/accounts?select=user_id,display_name,account_roles(role)', {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  if (r.status === 200 && Array.isArray(r.body) && r.body[0] && Array.isArray(r.body[0].account_roles)) {
    ok('select dengan relasi account_roles', `${r.body[0].account_roles.map(x => x.role).join(',')}`);
  } else {
    bad('select relasi account_roles', `${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);
  }

  // ----------------------------------------------------------
  console.log('\n── Alur bisnis (owner) ──');
  const ownerEmail = `owner${Date.now()}@example.com`;
  r = await req('/auth/v1/signup', {
    method: 'POST',
    body: JSON.stringify({ email: ownerEmail, password: 'rahasia12345', data: { display_name: 'Owner Test' } }),
  });
  if (r.status === 200 && r.body?.user) ok('Signup owner baru', ownerEmail);
  else bad('Signup owner', `${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);

  const ownerToken = r.body?.access_token;
  const ownerId = r.body?.user?.id;

  // Account dibuat via RPC ensure_account_exists
  r = await req('/rest/v1/rpc/ensure_account_exists', {
    method: 'POST',
    headers: { Authorization: `Bearer ${ownerToken}` },
    body: JSON.stringify({ p_user_id: ownerId, p_display_name: 'Owner Test', p_phone_e164: '+628123456789' }),
  });
  r.status === 200 && r.body?.status ? ok('RPC ensure_account_exists', r.body.status) : bad('ensure_account_exists', `${r.status} ${JSON.stringify(r.body).slice(0, 120)}`);

  // Role owner harus otomatis ada
  r = await req(`/rest/v1/account_roles?user_id=eq.${ownerId}`, {
    headers: { Authorization: `Bearer ${ownerToken}` },
  });
  if (r.status === 200 && r.body?.length === 1 && r.body[0].role === 'owner') ok('Role owner otomatis dibuat');
  else bad('Role owner otomatis', JSON.stringify(r.body).slice(0, 160));

  // Admin harus bisa lihat akun owner
  r = await req(`/rest/v1/accounts?user_id=eq.${ownerId}`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  r.status === 200 && r.body?.length === 1 ? ok('Admin bisa lihat akun owner') : bad('Admin lihat akun owner', `${r.status}`);

  // ----------------------------------------------------------
  console.log('\n── RPC publik ──');
  r = await req('/rest/v1/rpc/get_business_by_slug', {
    method: 'POST',
    body: JSON.stringify({ p_slug: 'tidak-ada' }),
  });
  r.status === 200 && Array.isArray(r.body) && r.body.length === 0
    ? ok('get_business_by_slug publik (slug tidak ada -> [])')
    : bad('get_business_by_slug', `${r.status}`);

  r = await req('/rest/v1/rpc/validate_card_for_activation', {
    method: 'POST',
    body: JSON.stringify({ p_token: 'tidak-ada' }),
  });
  r.status === 200 && r.body?.error === 'invalid'
    ? ok('validate_card_for_activation publik (token salah -> invalid)')
    : bad('validate_card_for_activation', `${r.status} ${JSON.stringify(r.body).slice(0, 120)}`);

  r = await req('/rest/v1/rpc/allocate_cards_to_reseller', {
    method: 'POST',
    body: JSON.stringify({ p_card_ids: [], p_reseller_id: 'x', p_idempotency_key: 'y' }),
  });
  r.status === 401 ? ok('RPC admin tanpa login ditolak (401)') : bad('RPC admin tanpa login', `${r.status}`);

  // ----------------------------------------------------------
  console.log('\n── Storage ──');
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64'
  );
  const objectPath = `${ownerId}/logos/test-${Date.now()}.png`;

  r = await req(`/storage/v1/object/business-assets/${objectPath}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${ownerToken}`, 'Content-Type': 'image/png' },
    body: png,
  });
  r.status === 200 && r.body?.Key ? ok('Upload gambar ke storage') : bad('Upload storage', `${r.status} ${JSON.stringify(r.body).slice(0, 140)}`);

  r = await req(`/storage/v1/object/public/business-assets/${objectPath}`);
  r.status === 200 ? ok('Akses publik file storage') : bad('Akses publik storage', `${r.status}`);

  // Upload ke folder user lain harus ditolak
  r = await req(`/storage/v1/object/business-assets/${adminIdSafe()}/logos/hack.png`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${ownerToken}`, 'Content-Type': 'image/png' },
    body: png,
  });
  r.status === 403 ? ok('Upload ke folder user lain ditolak (403)') : bad('Isolasi storage', `${r.status}`);

  // Tipe file tidak diizinkan
  r = await req(`/storage/v1/object/business-assets/${ownerId}/logos/x.svg`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${ownerToken}`, 'Content-Type': 'image/svg+xml' },
    body: Buffer.from('<svg/>'),
  });
  r.status === 400 ? ok('MIME tidak diizinkan ditolak (400)') : bad('Validasi MIME', `${r.status}`);

  // ----------------------------------------------------------
  console.log('\n── Logout ──');
  r = await req('/auth/v1/logout', { method: 'POST', body: JSON.stringify({ refresh_token: rotatedRefresh }) });
  r.status === 204 ? ok('Logout (204)') : bad('Logout', `${r.status}`);

  r = await req('/auth/v1/token?grant_type=refresh_token', {
    method: 'POST',
    body: JSON.stringify({ refresh_token: rotatedRefresh }),
  });
  r.status === 400 ? ok('Refresh setelah logout ditolak') : bad('Refresh setelah logout', `${r.status}`);

  // ----------------------------------------------------------
  console.log('\n' + '='.repeat(52));
  if (fail === 0) {
    console.log(`✅ SEMUA ${pass} PENGUJIAN LULUS`);
  } else {
    console.log(`⛔ ${fail} gagal, ${pass} lulus`);
    console.log('   Gagal:', failures.join(', '));
  }
  process.exit(fail === 0 ? 0 : 1);
}

function adminIdSafe() {
  return '00000000-0000-4000-8000-000000000000';
}

main().catch(err => {
  console.error('❌ Test error:', err.message);
  process.exit(1);
});
