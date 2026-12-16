/**
 * server/test/queries.js - Uji pola query yang benar-benar dipakai frontend.
 *
 * Fokus pada bentuk select/filter yang rumit: relasi bertingkat,
 * or(), in(), filter(), match(), order+limit, maybeSingle.
 */

require('../config');

const BASE = process.argv[2] || process.env.E2E_BASE || 'http://localhost:3100';

let pass = 0;
let fail = 0;
const failures = [];
function ok(l, d = '') { pass += 1; console.log(`✅ ${l}${d ? ` — ${d}` : ''}`); }
function bad(l, d = '') { fail += 1; failures.push(l); console.log(`❌ ${l}${d ? ` — ${d}` : ''}`); }

async function req(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body !== undefined && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  const resp = await fetch(BASE + path, { ...options, headers });
  const text = await resp.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { status: resp.status, body };
}

const auth = t => ({ Authorization: `Bearer ${t}` });
const stamp = Date.now();

async function main() {
  console.log(`\n🧩 Uji pola query frontend terhadap ${BASE}\n`);

  let r = await req('/auth/v1/token?grant_type=password', {
    method: 'POST',
    body: JSON.stringify({
      email: process.env.ADMIN_EMAIL || 'admin@spnbdigital.id',
      password: process.env.ADMIN_PASSWORD || 'AdminRahasia2026',
    }),
  });
  const adminToken = r.body?.access_token;
  const adminId = r.body?.user?.id;
  if (!adminToken) { bad('Login admin'); return finish(); }

  // Owner
  r = await req('/auth/v1/signup', {
    method: 'POST',
    body: JSON.stringify({ email: `q${stamp}@example.com`, password: 'rahasia12345', data: { display_name: 'Owner Query' } }),
  });
  const ownerToken = r.body?.access_token;
  const ownerId = r.body?.user?.id;

  await req('/rest/v1/rpc/ensure_account_exists', {
    method: 'POST', headers: auth(ownerToken),
    body: JSON.stringify({ p_user_id: ownerId, p_display_name: 'Owner Query', p_phone_e164: null }),
  });

  // Usaha + slug
  r = await req('/rest/v1/businesses?select=*', {
    method: 'POST', headers: { ...auth(ownerToken), Prefer: 'return=representation' },
    body: JSON.stringify({ owner_id: ownerId, name: `Usaha Query ${stamp}`, google_review_url: 'https://g.page/r/Q/review' }),
  });
  const businessId = r.body?.[0]?.id;
  const slug = `usaha-query-${stamp}`;
  await req('/rest/v1/business_slugs', {
    method: 'POST', headers: { ...auth(ownerToken), Prefer: 'return=representation' },
    body: JSON.stringify({ slug, business_id: businessId, is_current: true }),
  });

  // Batch + kartu
  r = await req('/rest/v1/card_batches?select=*', {
    method: 'POST', headers: { ...auth(adminToken), Prefer: 'return=representation' },
    body: JSON.stringify({
      batch_code: `QB-${String(stamp).slice(-6)}`, serial_prefix: 'QK',
      starting_number: 1, quantity: 2, status: 'ready', created_by: adminId,
    }),
  });
  const batchId = r.body?.[0]?.id;

  r = await req('/rest/v1/cards?select=*', {
    method: 'POST', headers: { ...auth(adminToken), Prefer: 'return=representation' },
    body: JSON.stringify([1, 2].map(n => ({
      serial: `QK-${String(n).padStart(6, '0')}-${String(stamp).slice(-4)}`,
      batch_id: batchId, lifecycle_state: 'admin_stock', provisioning_state: 'ready',
    }))),
  });
  const cards = r.body;

  // Admin menandai kartu pertama terjual lalu klaim ke owner
  r = await req('/rest/v1/rpc/admin_mark_card_sold', {
    method: 'POST', headers: auth(adminToken),
    body: JSON.stringify({ p_card_id: cards[0].id, p_idempotency_key: crypto.randomUUID() }),
  });
  r.body?.status === 'success' ? ok('admin_mark_card_sold') : bad('admin_mark_card_sold', JSON.stringify(r.body).slice(0, 160));

  // Idempotensi admin_mark_card_sold pada kartu yang sudah sold -> invalid_state
  r = await req('/rest/v1/rpc/admin_mark_card_sold', {
    method: 'POST', headers: auth(adminToken),
    body: JSON.stringify({ p_card_id: cards[0].id, p_idempotency_key: crypto.randomUUID() }),
  });
  r.body?.error === 'invalid_state' ? ok('admin_mark_card_sold ulang -> invalid_state') : bad('admin_mark_card_sold ulang', JSON.stringify(r.body).slice(0, 160));

  r = await req('/rest/v1/rpc/claim_card_for_owner', {
    method: 'POST', headers: auth(ownerToken),
    body: JSON.stringify({ p_card_id: cards[0].id, p_owner_id: ownerId, p_business_id: businessId, p_destination_mode: 'profile' }),
  });
  r.body?.status === 'success' ? ok('Klaim kartu dengan mode profile') : bad('Klaim kartu', JSON.stringify(r.body).slice(0, 160));

  // ----------------------------------------------------------
  // 1. Select bertingkat: cards -> businesses -> business_slugs (activation.js:26)
  // ----------------------------------------------------------
  const nested = 'id, serial, destination_mode, business_id, businesses(id, name, google_review_url, status, business_slugs(slug, is_current))';
  r = await req(`/rest/v1/cards?select=${encodeURIComponent(nested)}&id=eq.${cards[0].id}`, { headers: auth(ownerToken) });
  if (r.status === 200 && Array.isArray(r.body) && r.body.length === 1) {
    const card = r.body[0];
    const biz = card.businesses;
    if (biz && biz.id === businessId && Array.isArray(biz.business_slugs) && biz.business_slugs.some(s => s.slug === slug && s.is_current)) {
      ok('Relasi bertingkat cards -> businesses -> business_slugs');
    } else {
      bad('Relasi bertingkat', JSON.stringify(card).slice(0, 240));
    }
  } else {
    bad('Query relasi bertingkat', `${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  }

  // ----------------------------------------------------------
  // 2. or() dengan id/serial (activation.js:39)
  // ----------------------------------------------------------
  r = await req(`/rest/v1/cards?select=id,serial&or=${encodeURIComponent(`id.eq.${cards[0].id},serial.eq.${cards[1].serial}`)}`, {
    headers: auth(ownerToken),
  });
  // RLS: owner hanya boleh lihat kartu miliknya -> hanya 1 baris (kartu yang diklaim)
  Array.isArray(r.body) && r.body.length === 1 && r.body[0].id === cards[0].id
    ? ok('or() pada id/serial dengan RLS owner')
    : bad('or() query', JSON.stringify(r.body).slice(0, 200));

  r = await req(`/rest/v1/cards?select=id,serial&or=${encodeURIComponent(`id.eq.${cards[0].id},serial.eq.${cards[1].serial}`)}`, {
    headers: auth(adminToken),
  });
  Array.isArray(r.body) && r.body.length >= 2
    ? ok('or() sebagai admin mengembalikan keduanya')
    : bad('or() admin', JSON.stringify(r.body).slice(0, 200));

  // ----------------------------------------------------------
  // 3. in() pada kolom id
  // ----------------------------------------------------------
  r = await req(`/rest/v1/cards?select=id&id=in.(${cards.map(c => c.id).join(',')})`, { headers: auth(adminToken) });
  Array.isArray(r.body) && r.body.length === 2 ? ok('in() filter') : bad('in() filter', JSON.stringify(r.body).slice(0, 160));

  // ----------------------------------------------------------
  // 4. filter(col, 'gte', ...) dan order + limit
  // ----------------------------------------------------------
  r = await req(`/rest/v1/interaction_events?select=id,occurred_at&occurred_at=gte.1970-01-01&order=occurred_at.desc&limit=2`, {
    headers: auth(adminToken),
  });
  r.status === 200 && Array.isArray(r.body) && r.body.length <= 2
    ? ok('gte + order desc + limit')
    : bad('gte/order/limit', `${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);

  // ----------------------------------------------------------
  // 5. maybeSingle pada data yang tidak ada -> null tanpa error
  // ----------------------------------------------------------
  r = await req(`/rest/v1/businesses?select=*&id=eq.${'0'.repeat(8)}-0000-4000-8000-000000000000`, {
    headers: { ...auth(ownerToken), Accept: 'application/vnd.pgrst.object+json' },
  });
  r.status === 406
    ? ok('single() tanpa baris -> 406 (sesuai supabase-js)', String(r.body?.code))
    : bad('single() tanpa baris', `${r.status}`);

  // ----------------------------------------------------------
  // 6. order dengan arah asc/desc ganda
  // ----------------------------------------------------------
  r = await req('/rest/v1/business_slugs?select=slug,is_current&order=is_current.desc,slug.asc', {
    headers: auth(adminToken),
  });
  r.status === 200 && Array.isArray(r.body) ? ok('order dua kolom') : bad('order dua kolom', `${r.status}`);

  // ----------------------------------------------------------
  // 7. notifikasi milik sendiri
  // ----------------------------------------------------------
  r = await req('/rest/v1/notifications?select=*&order=created_at.desc', { headers: auth(ownerToken) });
  Array.isArray(r.body) && r.body.length === 0 ? ok('notifications kosong untuk user baru') : bad('notifications', JSON.stringify(r.body).slice(0, 160));

  r = await req('/rest/v1/notifications', {
    method: 'POST', headers: { ...auth(ownerToken), Prefer: 'return=representation' },
    body: JSON.stringify({ user_id: ownerId, type: 'system', title: 'Uji', message: 'Pesan uji' }),
  });
  if (r.status === 201 && r.body?.[0]?.id) {
    ok('insert notifications');
    const notifId = r.body[0].id;
    r = await req(`/rest/v1/notifications?id=eq.${notifId}`, {
      method: 'PATCH', headers: { ...auth(ownerToken), Prefer: 'return=representation' },
      body: JSON.stringify({ read: true }),
    });
    r.status === 200 && r.body?.[0]?.read ? ok('update notifications (tandai dibaca)') : bad('update notifications', `${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);

    // User lain tidak boleh membaca notifikasi ini
    r = await req('/auth/v1/signup', {
      method: 'POST', body: JSON.stringify({ email: `n${stamp}@example.com`, password: 'rahasia12345' }),
    });
    const otherToken = r.body?.access_token;
    r = await req('/rest/v1/notifications', { headers: auth(otherToken) });
    Array.isArray(r.body) && r.body.length === 0 ? ok('Notifikasi user lain tidak terlihat') : bad('RLS notifications', JSON.stringify(r.body).slice(0, 160));
  } else {
    bad('insert notifications', `${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  }

  // ----------------------------------------------------------
  // 8. Profil publik lengkap: RPC slug + links
  // ----------------------------------------------------------
  r = await req('/rest/v1/profile_links', {
    method: 'POST', headers: { ...auth(ownerToken), Prefer: 'return=representation' },
    body: JSON.stringify([
      { business_id: businessId, link_type: 'instagram', label: 'Instagram', destination_url: 'https://instagram.com/x', sort_order: 2, is_active: true },
      { business_id: businessId, link_type: 'website', label: 'Situs', destination_url: 'https://example.com', sort_order: 1, is_active: true },
    ]),
  });
  r.status === 201 && r.body?.length === 2 ? ok('insert 2 profile_links') : bad('insert profile_links', `${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);

  r = await req('/rest/v1/rpc/get_profile_links', { method: 'POST', body: JSON.stringify({ p_business_id: businessId }) });
  if (Array.isArray(r.body) && r.body.length === 2 && r.body[0].sort_order === 1) {
    ok('get_profile_links terurut & publik');
  } else {
    bad('get_profile_links', JSON.stringify(r.body).slice(0, 200));
  }

  // Tautan nonaktif tidak boleh muncul
  await req(`/rest/v1/profile_links?link_type=eq.website`, {
    method: 'PATCH', headers: auth(ownerToken), body: JSON.stringify({ is_active: false }),
  });
  r = await req('/rest/v1/rpc/get_profile_links', { method: 'POST', body: JSON.stringify({ p_business_id: businessId }) });
  Array.isArray(r.body) && r.body.length === 1 ? ok('Tautan nonaktif tersembunyi') : bad('Filter is_active', JSON.stringify(r.body).slice(0, 160));

  // ----------------------------------------------------------
  // 9. Profil publik: business nonaktif tidak bisa diakses
  // ----------------------------------------------------------
  await req(`/rest/v1/businesses?id=eq.${businessId}`, {
    method: 'PATCH', headers: auth(ownerToken), body: JSON.stringify({ status: 'suspended' }),
  });
  r = await req('/rest/v1/rpc/get_business_by_slug', { method: 'POST', body: JSON.stringify({ p_slug: slug }) });
  Array.isArray(r.body) && r.body.length === 0 ? ok('Usaha disuspend tidak tampil publik') : bad('Usaha disuspend', JSON.stringify(r.body).slice(0, 160));

  r = await req(`/rest/v1/businesses?id=eq.${businessId}`, {});
  Array.isArray(r.body) && r.body.length === 0 ? ok('Usaha disuspend juga tersembunyi dari tamu via tabel') : bad('RLS businesses anon', JSON.stringify(r.body).slice(0, 160));

  r = await req(`/rest/v1/business_slugs?select=slug&slug=eq.${slug}`, {});
  Array.isArray(r.body) && r.body.length === 1 ? ok('Slug publik tetap terbaca (is_current)') : bad('Slug publik', JSON.stringify(r.body).slice(0, 160));

  await req(`/rest/v1/businesses?id=eq.${businessId}`, {
    method: 'PATCH', headers: auth(ownerToken), body: JSON.stringify({ status: 'active' }),
  });

  // ----------------------------------------------------------
  // 10. Kolom tidak dikenal harus error, bukan crash
  // ----------------------------------------------------------
  r = await req('/rest/v1/businesses?select=kolom_ajaib', { headers: auth(adminToken) });
  r.status === 200 && Array.isArray(r.body) && r.body[0]?.kolom_ajaib === null
    ? ok('Kolom tidak dikenal -> null (tidak crash)')
    : bad('Kolom tidak dikenal', `${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);

  r = await req('/rest/v1/businesses?kolom_ajaib=eq.x', { headers: auth(adminToken) });
  r.status === 400 ? ok('Filter kolom tidak dikenal -> 400') : bad('Filter kolom asing', `${r.status}`);

  // ----------------------------------------------------------
  // 11. Injection lewat query string
  // ----------------------------------------------------------
  r = await req(`/rest/v1/businesses?select=*&name=eq.${encodeURIComponent("' OR 1=1 --")}`, { headers: auth(adminToken) });
  r.status === 200 && Array.isArray(r.body) && r.body.length === 0
    ? ok('Percobaan SQL injection tidak berhasil')
    : bad('SQL injection', `${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);

  r = await req(`/rest/v1/businesses?select=${encodeURIComponent('id); DROP TABLE cards; --')}`, { headers: auth(adminToken) });
  r.status === 200 || r.status === 400 ? ok('select berbahaya tidak mengeksekusi SQL', String(r.status)) : bad('select berbahaya', `${r.status}`);

  r = await req('/rest/v1/cards?select=id&limit=1', { headers: auth(adminToken) });
  Array.isArray(r.body) && r.body.length === 1 ? ok('Tabel cards masih utuh') : bad('Tabel cards rusak', `${r.status}`);

  finish();
}

function finish() {
  console.log('\n' + '='.repeat(52));
  if (fail === 0) console.log(`✅ SEMUA ${pass} PENGUJIAN QUERY LULUS`);
  else { console.log(`⛔ ${fail} gagal, ${pass} lulus`); console.log('   Gagal:', failures.join(', ')); }
  process.exit(fail === 0 ? 0 : 1);
}

main().catch(e => { console.error('❌', e.stack || e.message); process.exit(1); });
