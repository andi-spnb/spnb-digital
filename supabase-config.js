/**
 * SPNB DIGITAL - Konfigurasi backend
 *
 * Aplikasi kini memakai backend sendiri (lihat server/), bukan Supabase
 * cloud. Nilai di bawah hanya penanda bahwa klien memakai shim lokal.
 *
 * Jangan menaruh kredensial rahasia di file ini: semua yang ada di sini
 * terkirim ke browser.
 */

const SUPABASE_URL = window.location.origin;
const SUPABASE_ANON_KEY = 'local-backend';

// Nama bucket storage untuk logo & banner usaha.
const STORAGE_BUCKET = 'business-assets';
