# SPNB DIGITAL

Kartu Google Review NFC + QR, berjalan di VPS sendiri dengan Express + SQLite.
Tanpa Supabase, tanpa Vercel, tanpa layanan pihak ketiga selain CDN html5-qrcode.

## Arsitektur

```
Browser (frontend lama, 24 file JS tidak diubah)
   │  window.supabase.createClient()
   ▼
js/supabase-shim.js   ← meniru supabase-js, bicara ke origin sendiri
   │  /auth/v1/*  /rest/v1/*  /storage/v1/*
   ▼
server/server.js      ← Express 5
   ├── server/auth    ← signup/login/refresh (scrypt + HMAC token)
   ├── server/db      ← node:sqlite + query engine PostgREST-like
   └── server/rpc     ← 16 fungsi SQL port ke SQLite
   ▼
server/data/spnb.sqlite  (WAL mode)
```

Dependensi runtime hanya `express`. Node minimal **22** (modul `node:sqlite`).

## Jalankan lokal

```bash
cp .env.example .env          # lalu isi JWT_SECRET, ADMIN_EMAIL, ADMIN_PASSWORD
npm install
npm start                     # http://localhost:3000
```

Akun admin dibuat otomatis saat server start dari `ADMIN_EMAIL` +
`ADMIN_PASSWORD` di `.env` (password minimal 10 karakter). Buka
`http://localhost:3000`, login dengan akun admin.

## Deploy ke VPS (Dokploy)

1. Push repo ini ke GitHub.
2. Di Dokploy: **Create Project → Application**, pilih repo dan branch `master`.
3. Build type: **Dockerfile** (file `Dockerfile` di root).
4. Domain: `card.spnbdigital.id`, port `3000`, aktifkan HTTPS.
5. Environment variables (lihat `.env.example`):
   - `JWT_SECRET` (wajib, `openssl rand -hex 32`)
   - `PUBLIC_URL=https://card.spnbdigital.id`
   - `NODE_ENV=production`
   - `ADMIN_EMAIL` + `ADMIN_PASSWORD` (dipakai membuat admin otomatis)
   - `REQUIRE_EMAIL_CONFIRMATION=false` (tanpa SMTP)
6. Volume: mount ke `/data` (diisi `DB_PATH=/data/spnb.sqlite`, `UPLOAD_DIR=/data/uploads`).
7. Deploy. Akun admin dibuat otomatis saat start, tidak perlu perintah tambahan.

Atau dengan docker compose langsung di VPS:

```bash
docker compose up -d --build
```

## Testing

```bash
npm test          # 7 suite: fresh, e2e, flow, queries, shim, xss, storage-fail
```

Uji browser (butuh Chrome/Edge):

```bash
node server/test/ui.js        # render halaman, XSS di profil, rute terlindungi
node server/test/ui-login.js  # alur login -> dashboard -> logout
node server/test/ui-shot.js   # screenshot untuk verifikasi visual
```

Total **203 pengujian** (165 API/backend + 38 browser).

## Bug yang diperbaiki

| Lokasi | Masalah | Perbaikan |
|---|---|---|
| `js/pages-auth.js:13` | Logo login memuat `https://spnbdigital.id/assets/img/1.png` yang mengembalikan HTML, bukan PNG | Diganti SVG lokal |
| `js/pages-profile.js:278-319` | Nama/deskripsi/alamat/label link dimasukkan mentah ke `innerHTML` (XSS) | `escapeHtml()`, `safeUrl()`, `safeColor()` di `js/helpers.js` |
| `index.html` | Mengandalkan CDN `unpkg.com/@supabase/supabase-js@2` (host Supabase sudah NXDOMAIN) | Diganti shim lokal |

## Struktur

```
index.html                # shell frontend (tidak diubah selain tag script)
js/                       # 24 file JS frontend asli + supabase-shim.js
server/
  server.js               # HTTP: auth, rest, rpc, storage, static
  config.js               # loader .env
  auth/index.js           # scrypt, HMAC token, sesi refresh
  db/                     # schema.sql, query engine, relasi, migrate
  rpc/index.js            # 16 fungsi port dari SQL Supabase
  data/                   # database + upload (di-gitignore)
  test/                   # 8 file pengujian
Dockerfile, docker-entrypoint.sh, docker-compose.yml
```
