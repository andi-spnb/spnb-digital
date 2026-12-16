/**
 * server/test/shim.js - Uji shim supabase-js terhadap server sungguhan.
 *
 * Memuat js/supabase-shim.js apa adanya di dalam sandbox (window,
 * localStorage, fetch) lalu menjalankan panggilan yang sama seperti
 * yang dipakai frontend. Ini membuktikan kontrak shim <-> server.
 */

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const BASE = process.argv[2] || process.env.E2E_BASE || 'http://localhost:3100';
const ROOT = path.join(__dirname, '..', '..');

let pass = 0;
let fail = 0;
const failures = [];
function ok(l, d = '') { pass += 1; console.log(`✅ ${l}${d ? ` — ${d}` : ''}`); }
function bad(l, d = '') { fail += 1; failures.push(l); console.log(`❌ ${l}${d ? ` — ${d}` : ''}`); }

// ------------------------------------------------------------
// Sandbox mirip browser
// ------------------------------------------------------------

const store = new Map();
const sandbox = {
  console,
  setTimeout,
  clearTimeout,
  fetch: (url, opts) => fetch(url, opts),
  AbortController,
  URL,
  URLSearchParams,
  Blob,
  FormData,
  ArrayBuffer,
  Blob: global.Blob,
  localStorage: {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k),
  },
};

sandbox.window = {
  location: {
    origin: BASE,
    pathname: '/',
    search: '',
    hash: '',
  },
  history: {
    replaceState: () => {},
  },
};

vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/supabase-shim.js'), 'utf8'), sandbox, {
  filename: 'js/supabase-shim.js',
});

const client = sandbox.window.supabase.createClient(BASE, 'local-backend');

const stamp = Date.now();

async function main() {
  console.log(`\n🔌 Uji shim supabase-js terhadap ${BASE}\n`);

  // ----------------------------------------------------------
  console.log('── Auth lewat shim ──');
  const email = `shim${stamp}@example.com`;

  let res = await client.auth.signUp({
    email,
    password: 'rahasia12345',
    options: { data: { display_name: 'Shim User' } },
  });
  if (res.error) bad('signUp', JSON.stringify(res.error).slice(0, 200));
  else if (!res.data?.user?.id) bad('signUp tanpa user', JSON.stringify(res.data).slice(0, 200));
  else ok('signUp', res.data.user.email);

  const userId = res.data?.user?.id;
  const session = res.data?.session;
  session?.access_token ? ok('signUp mengembalikan session') : bad('Session dari signUp', JSON.stringify(res.data).slice(0, 160));
  session?.expires_at ? ok('expires_at tersedia (dipakai supabase-js)') : bad('expires_at');

  // Session harus tersimpan sehingga getSession mengembalikannya
  res = await client.auth.getSession();
  res.data?.session?.access_token
    ? ok('getSession mengembalikan session tersimpan')
    : bad('getSession', JSON.stringify(res).slice(0, 200));

  res = await client.auth.getUser();
  res.data?.user?.id === userId ? ok('getUser') : bad('getUser', JSON.stringify(res).slice(0, 200));

  // Sesi palsu harus ditolak
  store.set('spnb.auth.session', JSON.stringify({ access_token: 'palsu.palsu', refresh_token: 'x' }));
  res = await client.auth.getUser();
  res.error ? ok('Token palsu ditolak getUser') : bad('Token palsu diterima', JSON.stringify(res).slice(0, 160));

  // Login ulang
  res = await client.auth.signInWithPassword({ email, password: 'rahasia12345' });
  res.error ? bad('signInWithPassword', JSON.stringify(res.error).slice(0, 160))
            : ok('signInWithPassword', res.data.user.email);

  res = await client.auth.signInWithPassword({ email, password: 'salah-sekali' });
  res.error ? ok('Password salah ditolak shim') : bad('Password salah diterima');

  // ----------------------------------------------------------
  console.log('\n── RPC lewat shim ──');
  res = await client.rpc('ensure_account_exists', {
    p_user_id: userId,
    p_display_name: 'Shim User',
    p_phone_e164: '+628123450000',
  });
  res.error ? bad('rpc ensure_account_exists', JSON.stringify(res.error).slice(0, 200))
            : ok('rpc ensure_account_exists', res.data?.status);

  res = await client.rpc('get_business_by_slug', { p_slug: 'tidak-ada-sama-sekali' });
  Array.isArray(res.data) && res.data.length === 0 ? ok('rpc publik tanpa login') : bad('rpc publik', JSON.stringify(res).slice(0, 160));

  res = await client.rpc('get_my_reseller_inventory');
  Array.isArray(res.data) ? ok('rpc tanpa argumen') : bad('rpc tanpa argumen', JSON.stringify(res).slice(0, 160));

  // ----------------------------------------------------------
  console.log('\n── Query builder lewat shim ──');
  res = await client.from('accounts').select('user_id, display_name').eq('user_id', userId);
  if (res.error) bad('select accounts', JSON.stringify(res.error).slice(0, 200));
  else if (Array.isArray(res.data) && res.data.length === 1 && res.data[0].user_id === userId) ok('select + eq');
  else bad('select accounts', JSON.stringify(res.data).slice(0, 160));

  // insert + single()
  res = await client.from('businesses').insert({
    owner_id: userId,
    name: `Shim Bisnis ${stamp}`,
    google_review_url: 'https://g.page/r/SHIM/review',
    description: 'Dibuat lewat shim',
  }).select().single();

  if (res.error) bad('insert + single', JSON.stringify(res.error).slice(0, 200));
  else if (res.data?.id) ok('insert + select + single', res.data.name);
  else bad('insert + single tanpa data', JSON.stringify(res.data).slice(0, 160));

  const businessId = res.data?.id;

  // insert dengan array (batch) seperti handleCreateBatch
  res = await client.from('business_slugs').insert({
    slug: `shim-bisnis-${stamp}`,
    business_id: businessId,
    is_current: true,
  });
  res.error ? bad('insert boolean true', JSON.stringify(res.error).slice(0, 200))
            : ok('insert dengan is_current: true');

  res = await client.from('businesses')
    .select('*, business_slugs(slug, is_current)')
    .eq('owner_id', userId)
    .order('created_at', { ascending: false });
  if (res.error) bad('select relasi', JSON.stringify(res.error).slice(0, 200));
  else if (Array.isArray(res.data) && res.data[0]?.business_slugs?.length === 1) ok('select relasi + order');
  else bad('select relasi', JSON.stringify(res.data).slice(0, 240));

  // Ambil slug publik tanpa login
  await client.auth.signOut();
  store.delete('spnb.auth.session');

  res = await client.from('business_slugs')
    .select('business_id, businesses(*)')
    .eq('slug', `shim-bisnis-${stamp}`)
    .eq('is_current', true)
    .single();
  if (res.error) bad('getBusinessBySlug lewat shim', JSON.stringify(res.error).slice(0, 240));
  else if (res.data?.businesses?.id === businessId) ok('getBusinessBySlug lewat shim (anon)');
  else bad('getBusinessBySlug lewat shim', JSON.stringify(res.data).slice(0, 240));

  res = await client.from('business_slugs')
    .select('slug')
    .eq('slug', 'slug-yang-tidak-ada-sama-sekali')
    .maybeSingle();
  res.error === null && res.data === null
    ? ok('maybeSingle tanpa baris -> data null, error null')
    : bad('maybeSingle', JSON.stringify(res).slice(0, 200));

  res = await client.from('business_slugs')
    .select('slug')
    .eq('slug', 'slug-yang-tidak-ada-sama-sekali')
    .single();
  res.error?.code === 'PGRST116'
    ? ok('single tanpa baris -> error PGRST116')
    : bad('single tanpa baris', JSON.stringify(res).slice(0, 200));

  // ----------------------------------------------------------
  console.log('\n── Storage lewat shim ──');
  res = await client.auth.signInWithPassword({ email, password: 'rahasia12345' });
  if (res.error) bad('login ulang', JSON.stringify(res.error).slice(0, 160));

  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64'
  );
  const filePath = `${userId}/logos/shim-${stamp}.png`;
  const file = new Blob([png], { type: 'image/png' });

  res = await client.storage.from('business-assets').upload(filePath, file);
  res.error ? bad('storage upload', JSON.stringify(res.error).slice(0, 200))
            : ok('storage upload', res.data?.Key || res.data?.path || 'ok');

  const pub = client.storage.from('business-assets').getPublicUrl(filePath);
  pub.data?.publicUrl?.includes(`/storage/v1/object/public/business-assets/${userId}/`)
    ? ok('getPublicUrl', pub.data.publicUrl.replace(BASE, ''))
    : bad('getPublicUrl', JSON.stringify(pub).slice(0, 200));

  const fetched = await fetch(pub.data.publicUrl);
  fetched.ok ? ok('URL publik bisa diakses') : bad('URL publik', String(fetched.status));

  res = await client.storage.from('business-assets').remove([filePath]);
  res.error ? bad('storage remove', JSON.stringify(res.error).slice(0, 200)) : ok('storage remove');

  // ----------------------------------------------------------
  console.log('\n── onAuthStateChange ──');
  const events = [];
  const sub = client.auth.onAuthStateChange((event) => events.push(event));
  await new Promise(r => setTimeout(r, 50));
  events.includes('INITIAL_SESSION') ? ok('Event INITIAL_SESSION dipancarkan') : bad('INITIAL_SESSION', events.join(','));

  await client.auth.signOut();
  events.includes('SIGNED_OUT') ? ok('Event SIGNED_OUT dipancarkan') : bad('SIGNED_OUT', events.join(','));
  sub?.data?.subscription?.unsubscribe ? ok('unsubscribe tersedia') : bad('unsubscribe');

  res = await client.auth.getSession();
  res.data?.session === null ? ok('Session kosong setelah logout') : bad('Session setelah logout', JSON.stringify(res).slice(0, 160));

  finish();
}

function finish() {
  console.log('\n' + '='.repeat(52));
  if (fail === 0) console.log(`✅ SEMUA ${pass} PENGUJIAN SHIM LULUS`);
  else { console.log(`⛔ ${fail} gagal, ${pass} lulus`); console.log('   Gagal:', failures.join(', ')); }
  process.exit(fail === 0 ? 0 : 1);
}

main().catch(e => { console.error('❌', e.stack || e.message); process.exit(1); });
