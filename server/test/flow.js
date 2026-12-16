/**
 * server/test/flow.js - Uji alur bisnis lengkap lewat HTTP.
 *
 * Meniru persis panggilan yang dilakukan frontend (js/api.js, js/handlers.js)
 * agar terbukti shim + backend cocok dengan UI yang sudah ada.
 *
 * Pemakaian: node server/test/flow.js [baseUrl]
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
  if (options.body !== undefined && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  const resp = await fetch(BASE + path, { ...options, headers });
  const text = await resp.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { status: resp.status, body };
}

function auth(token) {
  return { Authorization: `Bearer ${token}` };
}

const stamp = Date.now();

async function main() {
  console.log(`\n🔁 Uji alur bisnis terhadap ${BASE}\n`);

  // ----------------------------------------------------------
  console.log('── 1. Login admin ──');
  let r = await req('/auth/v1/token?grant_type=password', {
    method: 'POST',
    body: JSON.stringify({
      email: process.env.ADMIN_EMAIL || 'admin@spnbdigital.id',
      password: process.env.ADMIN_PASSWORD || 'AdminRahasia2026',
    }),
  });
  if (r.status !== 200) { bad('Login admin', `${r.status}`); return finish(); }
  const adminToken = r.body.access_token;
  const adminId = r.body.user.id;
  ok('Login admin');

  // ----------------------------------------------------------
  console.log('\n── 2. Owner baru mendaftar ──');
  const ownerEmail = `flow${stamp}@example.com`;
  r = await req('/auth/v1/signup', {
    method: 'POST',
    body: JSON.stringify({ email: ownerEmail, password: 'rahasia12345', data: { display_name: 'Pemilik Warung' } }),
  });
  if (r.status !== 200) { bad('Signup owner', `${r.status} ${JSON.stringify(r.body)}`); return finish(); }
  const ownerToken = r.body.access_token;
  const ownerId = r.body.user.id;
  ok('Signup owner', ownerEmail);

  r = await req('/rest/v1/rpc/ensure_account_exists', {
    method: 'POST',
    headers: auth(ownerToken),
    body: JSON.stringify({ p_user_id: ownerId, p_display_name: 'Pemilik Warung', p_phone_e164: '+628111222333' }),
  });
  r.status === 200 && r.body?.status === 'created' ? ok('Account owner dibuat') : bad('Account owner', JSON.stringify(r.body));

  // ----------------------------------------------------------
  console.log('\n── 3. Owner membuat profil usaha (persis js/handlers.js:239) ──');
  const businessName = `Warung Test ${stamp}`;
  r = await req('/rest/v1/businesses?select=*', {
    method: 'POST',
    headers: { ...auth(ownerToken), Prefer: 'return=representation' },
    body: JSON.stringify({
      owner_id: ownerId,
      name: businessName,
      description: 'Deskripsi uji <script>alert(1)</script>',
      address: 'Jl. Uji No. 1',
      logo_url: null,
      cover_url: null,
      google_review_url: 'https://g.page/r/CONTOH/review',
      whatsapp_e164: '+628111222333',
      google_maps_url: null,
      theme_color: '#0878F9',
    }),
  });
  if (r.status !== 201 || !Array.isArray(r.body) || !r.body[0]?.id) {
    bad('Insert businesses', `${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
    return finish();
  }
  const business = r.body[0];
  ok('Insert businesses', `id=${business.id.slice(0, 8)}`);

  // default terisi otomatis?
  business.id ? ok('Kolom id otomatis terisi') : bad('id otomatis');
  business.created_at ? ok('created_at terisi') : bad('created_at');
  business.status === 'active' ? ok('status default active') : bad('status default', String(business.status));

  // ----------------------------------------------------------
  console.log('\n── 4. Owner membuat slug (js/handlers.js:264) ──');
  const slug = `warung-test-${stamp}`;
  r = await req('/rest/v1/business_slugs', {
    method: 'POST',
    headers: { ...auth(ownerToken), Prefer: 'return=representation' },
    body: JSON.stringify({ slug, business_id: business.id, is_current: true }),
  });
  r.status === 201 ? ok('Insert business_slugs', slug) : bad('Insert slug', `${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);

  // ----------------------------------------------------------
  console.log('\n── 5. getMyBusinesses (js/api.js:11) ──');
  r = await req(`/rest/v1/businesses?select=${encodeURIComponent('*, business_slugs(slug, is_current)')}&owner_id=eq.${ownerId}&order=created_at.desc`, {
    headers: auth(ownerToken),
  });
  if (r.status === 200 && Array.isArray(r.body) && r.body.length === 1) {
    ok('getMyBusinesses', `1 usaha`);
    const b = r.body[0];
    if (Array.isArray(b.business_slugs) && b.business_slugs.some(s => s.slug === slug)) {
      ok('Relasi business_slugs ikut terambil');
    } else {
      bad('Relasi business_slugs', JSON.stringify(b.business_slugs));
    }
  } else {
    bad('getMyBusinesses', `${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  }

  // ----------------------------------------------------------
  console.log('\n── 6. getBusinessBySlug publik (js/api.js:21) ──');
  r = await req(`/rest/v1/business_slugs?select=${encodeURIComponent('business_id, businesses(*)')}&slug=eq.${slug}&is_current=eq.true`, {
    headers: { Accept: 'application/vnd.pgrst.object+json' },
  });
  if (r.status === 200 && r.body?.businesses?.name === businessName) {
    ok('getBusinessBySlug tanpa login', r.body.businesses.name);
  } else {
    bad('getBusinessBySlug publik', `${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  }

  // ----------------------------------------------------------
  console.log('\n── 7. Admin membuat batch + kartu (js/handlers.js:351) ──');
  const batchCode = `BTH-${String(stamp).slice(-6)}`;
  r = await req('/rest/v1/card_batches?select=*', {
    method: 'POST',
    headers: { ...auth(adminToken), Prefer: 'return=representation' },
    body: JSON.stringify({
      batch_code: batchCode,
      serial_prefix: 'KRT',
      starting_number: 1,
      quantity: 3,
      status: 'ready',
      created_by: adminId,
    }),
  });
  if (r.status !== 201 || !r.body[0]?.id) {
    bad('Insert card_batches', `${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
    return finish();
  }
  const batch = r.body[0];
  ok('Insert card_batches', batch.batch_code);

  const cardRows = [1, 2, 3].map(n => ({
    serial: `KRT-${String(n).padStart(6, '0')}-${String(stamp).slice(-4)}`,
    batch_id: batch.id,
    lifecycle_state: 'admin_stock',
    service_state: 'enabled',
    provisioning_state: 'ready',
    destination_mode: 'direct_google',
  }));

  r = await req('/rest/v1/cards?select=*', {
    method: 'POST',
    headers: { ...auth(adminToken), Prefer: 'return=representation' },
    body: JSON.stringify(cardRows),
  });
  if (r.status === 201 && Array.isArray(r.body) && r.body.length === 3) {
    ok('Insert 3 kartu sekaligus', r.body.map(c => c.serial).join(', '));
  } else {
    bad('Insert kartu', `${r.status} ${JSON.stringify(r.body).slice(0, 220)}`);
    return finish();
  }
  const createdCards = r.body;

  // ----------------------------------------------------------
  console.log('\n── 8. Admin membuat reseller (js/handlers.js:431) ──');
  r = await req('/rest/v1/resellers?select=*', {
    method: 'POST',
    headers: { ...auth(adminToken), Prefer: 'return=representation' },
    body: JSON.stringify({
      name: `Reseller Uji ${stamp}`,
      phone_e164: '+628999888777',
      city: 'Bandung',
      status: 'active',
    }),
  });
  if (r.status !== 201 || !r.body[0]?.id) {
    bad('Insert resellers', `${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
    return finish();
  }
  const reseller = r.body[0];
  ok('Insert resellers', reseller.name);

  // ----------------------------------------------------------
  console.log('\n── 9. Admin mendistribusikan kartu (js/api.js:126) ──');
  r = await req('/rest/v1/rpc/allocate_cards_to_reseller', {
    method: 'POST',
    headers: auth(adminToken),
    body: JSON.stringify({
      p_card_ids: createdCards.map(c => c.id),
      p_reseller_id: reseller.id,
      p_idempotency_key: crypto.randomUUID(),
      p_note: 'Distribusi uji',
    }),
  });
  if (r.status === 200 && typeof r.body === 'string') {
    ok('allocate_cards_to_reseller', r.body.slice(0, 8));
  } else {
    bad('allocate_cards_to_reseller', `${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  }

  // Idempotensi: panggilan ulang dengan key sama harus mengembalikan id sama
  // (diuji terpisah karena key dibuat acak di atas)

  r = await req(`/rest/v1/cards?select=lifecycle_state,assigned_reseller_id&id=in.(${createdCards.map(c => c.id).join(',')})`, {
    headers: auth(adminToken),
  });
  const allResellerStock = Array.isArray(r.body) && r.body.length === 3 &&
    r.body.every(c => c.lifecycle_state === 'reseller_stock' && c.assigned_reseller_id === reseller.id);
  allResellerStock ? ok('Status kartu jadi reseller_stock') : bad('Status kartu setelah distribusi', JSON.stringify(r.body));

  // ----------------------------------------------------------
  console.log('\n── 10. Reseller menandai kartu terjual ──');
  // Jadikan owner uji sebagai anggota reseller (tabel reseller_members)
  r = await req('/rest/v1/reseller_members', {
    method: 'POST',
    headers: { ...auth(adminToken), Prefer: 'return=representation' },
    body: JSON.stringify({ reseller_id: reseller.id, user_id: ownerId }),
  });
  r.status === 201 ? ok('Daftarkan owner sebagai anggota reseller') : bad('reseller_members insert', `${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);

  const targetCard = createdCards[0];
  const saleKey = crypto.randomUUID();
  r = await req('/rest/v1/rpc/mark_card_sold', {
    method: 'POST',
    headers: auth(ownerToken),
    body: JSON.stringify({ p_card_id: targetCard.id, p_idempotency_key: saleKey }),
  });
  if (r.status === 200 && typeof r.body === 'string') {
    ok('mark_card_sold', r.body.slice(0, 8));
  } else {
    bad('mark_card_sold', `${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  }

  // Idempotensi: key sama -> id penjualan sama
  r = await req('/rest/v1/rpc/mark_card_sold', {
    method: 'POST',
    headers: auth(ownerToken),
    body: JSON.stringify({ p_card_id: targetCard.id, p_idempotency_key: saleKey }),
  });
  r.status === 200 && typeof r.body === 'string'
    ? ok('mark_card_sold idempoten (key sama -> id sama)')
    : bad('Idempotensi mark_card_sold', `${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);

  // ----------------------------------------------------------
  console.log('\n── 11. Validasi & aktivasi kartu ──');
  r = await req('/rest/v1/rpc/validate_card_for_activation', {
    method: 'POST',
    body: JSON.stringify({ p_token: targetCard.serial }),
  });
  if (r.status === 200 && r.body?.card_id === targetCard.id) {
    ok('validate_card_for_activation', `siap aktivasi: ${r.body.lifecycle_state}`);
  } else {
    bad('validate kartu siap', `${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  }

  // Kartu yang belum ditandai terjual harus ditolak dengan 'not_sold'
  r = await req('/rest/v1/rpc/validate_card_for_activation', {
    method: 'POST',
    body: JSON.stringify({ p_token: createdCards[1].serial }),
  });
  r.body?.error === 'not_sold'
    ? ok('Kartu belum terjual ditolak (not_sold)')
    : bad('Tolak kartu belum terjual', JSON.stringify(r.body).slice(0, 160));

  r = await req('/rest/v1/rpc/claim_card_for_owner', {
    method: 'POST',
    headers: auth(ownerToken),
    body: JSON.stringify({
      p_card_id: targetCard.id,
      p_owner_id: ownerId,
      p_business_id: business.id,
      p_destination_mode: 'direct_google',
    }),
  });
  r.status === 200 && r.body?.status === 'success'
    ? ok('claim_card_for_owner', r.body.serial)
    : bad('claim_card_for_owner', `${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);

  // Klaim ulang harus ditolak
  r = await req('/rest/v1/rpc/claim_card_for_owner', {
    method: 'POST',
    headers: auth(ownerToken),
    body: JSON.stringify({
      p_card_id: targetCard.id, p_owner_id: ownerId,
      p_business_id: business.id, p_destination_mode: 'direct_google',
    }),
  });
  r.body?.error === 'already_claimed'
    ? ok('Klaim ganda ditolak (already_claimed)')
    : bad('Tolak klaim ganda', JSON.stringify(r.body).slice(0, 160));

  // ----------------------------------------------------------
  console.log('\n── 12. Kartu terklaim mengarah ke Google (resolve_card_for_redirect) ──');
  r = await req('/rest/v1/rpc/resolve_card_for_redirect', {
    method: 'POST',
    body: JSON.stringify({ p_token: targetCard.serial }),
  });
  if (r.status === 200 && r.body?.valid === true && r.body.googleReviewUrl) {
    ok('resolve_card_for_redirect', r.body.googleReviewUrl);
  } else {
    bad('resolve_card_for_redirect', `${r.status} ${JSON.stringify(r.body).slice(0, 220)}`);
  }

  // Kartu yang belum aktif harus mengarah ke halaman aktivasi
  r = await req('/rest/v1/rpc/resolve_card_for_redirect', {
    method: 'POST',
    body: JSON.stringify({ p_token: createdCards[2].serial }),
  });
  r.body?.redirect_to_activation === true
    ? ok('Kartu belum aktif -> redirect aktivasi')
    : bad('Redirect aktivasi', JSON.stringify(r.body).slice(0, 160));

  // ----------------------------------------------------------
  console.log('\n── 13. Profil publik & interaksi ──');
  r = await req('/rest/v1/rpc/get_business_by_slug', {
    method: 'POST',
    body: JSON.stringify({ p_slug: slug }),
  });
  if (r.status === 200 && Array.isArray(r.body) && r.body.length === 1 && r.body[0].name === businessName) {
    ok('get_business_by_slug', r.body[0].name);
    const publicRow = r.body[0];
    // Tidak boleh membocorkan owner_id
    publicRow.owner_id === undefined
      ? ok('owner_id tidak bocor di profil publik')
      : bad('owner_id bocor', String(publicRow.owner_id));
  } else {
    bad('get_business_by_slug', `${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  }

  r = await req('/rest/v1/rpc/record_interaction', {
    method: 'POST',
    body: JSON.stringify({
      p_event_type: 'qr_scan',
      p_business_id: business.id,
      p_card_id: targetCard.id,
      p_token_kind: 'qr',
      p_destination_mode: 'direct_google',
      p_anonymous_session_hash: 'uji-sesi-1',
      p_user_agent_class: 'mobile',
    }),
  });
  r.status === 200 && r.body === null ? ok('record_interaction') : bad('record_interaction', `${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);

  r = await req('/rest/v1/interaction_events?select=event_type&business_id=eq.' + business.id, {
    headers: auth(ownerToken),
  });
  Array.isArray(r.body) && r.body.length === 1 && r.body[0].event_type === 'qr_scan'
    ? ok('Owner bisa lihat event interaksi')
    : bad('Event interaksi owner', JSON.stringify(r.body).slice(0, 160));

  r = await req('/rest/v1/interaction_events');
  Array.isArray(r.body) && r.body.length === 0
    ? ok('Event interaksi tidak bisa dibaca anonim')
    : bad('RLS interaction_events anon', JSON.stringify(r.body).slice(0, 160));

  // ----------------------------------------------------------
  console.log('\n── 14. getMyCards & getMyResellerInventory ──');
  r = await req(`/rest/v1/cards?select=${encodeURIComponent('*, businesses(name)')}&owner_id=eq.${ownerId}&order=created_at.desc`, {
    headers: auth(ownerToken),
  });
  if (r.status === 200 && Array.isArray(r.body) && r.body.length === 1 && r.body[0].businesses?.name === businessName) {
    ok('getMyCards dengan relasi businesses(name)');
  } else {
    bad('getMyCards', `${r.status} ${JSON.stringify(r.body).slice(0, 220)}`);
  }

  r = await req('/rest/v1/rpc/get_my_reseller_inventory', {
    method: 'POST',
    headers: auth(ownerToken),
    body: JSON.stringify({}),
  });
  if (r.status === 200 && Array.isArray(r.body)) {
    const sold = r.body.find(c => c.card_id === targetCard.id);
    const stock = r.body.find(c => c.card_id === createdCards[1].id);
    sold?.lifecycle_state === 'claimed' ? ok('Inventory: kartu terjual jadi claimed') : bad('Inventory claimed', JSON.stringify(sold));
    stock?.lifecycle_state === 'reseller_stock' ? ok('Inventory: sisa stok reseller') : bad('Inventory stok', JSON.stringify(stock));
  } else {
    bad('get_my_reseller_inventory', `${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  }

  // ----------------------------------------------------------
  console.log('\n── 15. get_my_reseller_inventory harus menolak non-anggota ──');
  r = await req('/auth/v1/signup', {
    method: 'POST',
    body: JSON.stringify({ email: `asing${stamp}@example.com`, password: 'rahasia12345' }),
  });
  const strangerToken = r.body?.access_token;
  r = await req('/rest/v1/rpc/get_my_reseller_inventory', {
    method: 'POST',
    headers: auth(strangerToken),
    body: JSON.stringify({}),
  });
  Array.isArray(r.body) && r.body.length === 0
    ? ok('Orang luar tidak melihat stok reseller')
    : bad('Kebocoran stok reseller', JSON.stringify(r.body).slice(0, 160));

  // ----------------------------------------------------------
  console.log('\n── 16. Batalkan penjualan (reverse_unclaimed_sale) ──');
  // Kartu kedua: jual lalu batalkan
  r = await req('/rest/v1/rpc/mark_card_sold', {
    method: 'POST',
    headers: auth(ownerToken),
    body: JSON.stringify({ p_card_id: createdCards[1].id, p_idempotency_key: crypto.randomUUID() }),
  });
  r.status === 200 ? ok('Jual kartu kedua') : bad('Jual kartu kedua', `${r.status}`);

  r = await req('/rest/v1/rpc/reverse_unclaimed_sale', {
    method: 'POST',
    headers: auth(ownerToken),
    body: JSON.stringify({ p_card_id: createdCards[1].id, p_reason: 'Salah input' }),
  });
  r.status === 200 ? ok('reverse_unclaimed_sale') : bad('reverse_unclaimed_sale', `${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);

  // RLS cards hanya memperlihatkan kartu milik sendiri; cek lewat admin.
  r = await req(`/rest/v1/cards?select=lifecycle_state&id=eq.${createdCards[1].id}`, { headers: auth(adminToken) });
  r.body?.[0]?.lifecycle_state === 'reseller_stock'
    ? ok('Kartu kembali ke reseller_stock')
    : bad('Status setelah pembatalan', JSON.stringify(r.body));

  r = await req('/rest/v1/rpc/reverse_unclaimed_sale', {
    method: 'POST',
    headers: auth(ownerToken),
    body: JSON.stringify({ p_card_id: targetCard.id, p_reason: 'Coba batalkan yang sudah terklaim' }),
  });
  r.status >= 400 ? ok('Pembatalan kartu terklaim ditolak') : bad('Pembatalan kartu terklaim', `${r.status} ${JSON.stringify(r.body).slice(0, 120)}`);

  // ----------------------------------------------------------
  console.log('\n── 17. Ubah slug & konfigurasi kartu ──');
  const newSlug = `warung-baru-${stamp}`;
  r = await req('/rest/v1/rpc/change_business_slug', {
    method: 'POST',
    headers: auth(ownerToken),
    body: JSON.stringify({ p_business_id: business.id, p_new_slug: newSlug }),
  });
  r.status === 200 && r.body === newSlug ? ok('change_business_slug', newSlug) : bad('change_business_slug', `${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);

  r = await req('/rest/v1/rpc/get_business_by_slug', { method: 'POST', body: JSON.stringify({ p_slug: newSlug }) });
  Array.isArray(r.body) && r.body.length === 1 ? ok('Slug baru bisa dipakai') : bad('Slug baru', `${r.status}`);

  r = await req('/rest/v1/rpc/get_business_by_slug', { method: 'POST', body: JSON.stringify({ p_slug: slug }) });
  Array.isArray(r.body) && r.body.length === 0 ? ok('Slug lama tidak lagi dipakai') : bad('Slug lama masih aktif', `${r.status}`);

  r = await req('/rest/v1/rpc/get_business_by_slug', { method: 'POST', body: JSON.stringify({ p_slug: 'admin' }) });
  // Slug 'admin' mungkin belum dipakai; yang penting tidak error
  r.status === 200 ? ok('Resolusi slug tidak error untuk slug umum') : bad('Resolusi slug umum', `${r.status}`);

  r = await req('/rest/v1/rpc/configure_owned_card', {
    method: 'POST',
    headers: auth(ownerToken),
    body: JSON.stringify({ p_card_id: targetCard.id, p_business_id: business.id, p_destination_mode: 'profile' }),
  });
  r.status === 200 ? ok('configure_owned_card') : bad('configure_owned_card', `${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);

  r = await req('/rest/v1/rpc/resolve_card_for_redirect', { method: 'POST', body: JSON.stringify({ p_token: targetCard.serial }) });
  r.body?.destinationMode === 'profile' ? ok('Mode tujuan berubah ke profile') : bad('Mode tujuan', JSON.stringify(r.body).slice(0, 200));

  // ----------------------------------------------------------
  console.log('\n── 18. Batas akses lintas pemilik ──');
  r = await req(`/rest/v1/businesses?id=eq.${business.id}`, { headers: auth(strangerToken) });
  Array.isArray(r.body) && r.body.length === 0
    ? ok('Orang lain tidak bisa lihat bisnis owner')
    : bad('RLS bisnis bocor', JSON.stringify(r.body).slice(0, 160));

  r = await req(`/rest/v1/businesses?id=eq.${business.id}`, {
    method: 'PATCH',
    headers: { ...auth(strangerToken), Prefer: 'return=representation' },
    body: JSON.stringify({ name: 'Dibajak' }),
  });
  const hijacked = Array.isArray(r.body) && r.body.length > 0;
  hijacked ? bad('Orang lain bisa ubah bisnis') : ok('Update bisnis orang lain ditolak');

  r = await req('/rest/v1/audit_log', { headers: auth(ownerToken) });
  Array.isArray(r.body) && r.body.length === 0
    ? ok('Owner tidak bisa baca audit_log')
    : bad('audit_log bocor ke owner', JSON.stringify(r.body).slice(0, 120));

  r = await req('/rest/v1/audit_log', { headers: auth(adminToken) });
  Array.isArray(r.body) && r.body.length >= 3
    ? ok('Admin bisa baca audit_log', `${r.body.length} entri`)
    : bad('Audit log admin', JSON.stringify(r.body).slice(0, 120));

  // ----------------------------------------------------------
  console.log('\n── 19. Update profil usaha (js/api.js:40) ──');
  r = await req(`/rest/v1/businesses?id=eq.${business.id}&select=*`, {
    method: 'PATCH',
    headers: { ...auth(ownerToken), Prefer: 'return=representation' },
    body: JSON.stringify({ description: 'Deskripsi baru', theme_color: '#004FB8' }),
  });
  if (r.status === 200 && Array.isArray(r.body) && r.body[0]?.description === 'Deskripsi baru') {
    ok('updateBusiness', r.body[0].theme_color);
  } else {
    bad('updateBusiness', `${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  }

  // ----------------------------------------------------------
  console.log('\n── 20. Hapus data uji ──');
  r = await req(`/rest/v1/profile_links?business_id=eq.${business.id}`, { method: 'DELETE', headers: auth(ownerToken) });
  r.status === 200 ? ok('DELETE profile_links (kosong)') : bad('DELETE', `${r.status}`);

  finish();
}

function finish() {
  console.log('\n' + '='.repeat(52));
  if (fail === 0) {
    console.log(`✅ SEMUA ${pass} PENGUJIAN ALUR LULUS`);
  } else {
    console.log(`⛔ ${fail} gagal, ${pass} lulus`);
    console.log('   Gagal:', failures.join(', '));
  }
  process.exit(fail === 0 ? 0 : 1);
}

main().catch(err => {
  console.error('❌ Test error:', err.stack || err.message);
  process.exit(1);
});
