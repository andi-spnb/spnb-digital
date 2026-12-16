# SPNB DIGITAL - Dokumentasi Backend

Backend self-hosted yang menggantikan Supabase. Semua endpoint memakai bentuk
respons yang sama seperti Supabase agar frontend (24 file JS) tidak perlu diubah.

## Komponen

| File | Tugas |
|---|---|
| `server/server.js` | Express: routing `/auth/v1`, `/rest/v1`, `/storage/v1`, file statis |
| `server/config.js` | Loader `.env` (tanpa dependency) |
| `server/auth/index.js` | signUp, signIn, refresh, scrypt, HMAC token |
| `server/db/index.js` | Koneksi SQLite (WAL), transaksi, uuid |
| `server/db/schema.sql` | 21 tabel (16 domain + auth + notifications) |
| `server/db/query.js` | Query engine PostgREST-like + RLS emulation |
| `server/db/relations.js` | Peta relasi untuk select bertingkat |
| `server/rpc/index.js` | 16 fungsi port dari SQL Supabase |
| `server/db/create-admin.js` | CLI buat/reset akun admin |

## Endpoint

### Auth

| Metode | Path | Keterangan |
|---|---|---|
| POST | `/auth/v1/signup` | Daftar; balik session atau token konfirmasi |
| POST | `/auth/v1/token?grant_type=password` | Login email/phone |
| POST | `/auth/v1/token?grant_type=refresh_token` | Rotasi refresh token |
| POST | `/auth/v1/logout` | Hapus semua sesi user |
| GET | `/auth/v1/user` | Profil user dari access token |
| PUT | `/auth/v1/user` | Ganti password / metadata |
| POST | `/auth/v1/resend` | Kirim ulang konfirmasi |
| POST | `/auth/v1/confirm` | Tukar token konfirmasi jadi session |

### REST (PostgREST-compatible)

| Metode | Path | Keterangan |
|---|---|---|
| GET | `/rest/v1/:table?select=...&col=eq.val` | Baca |
| POST | `/rest/v1/:table` | Insert (bisa array) |
| PATCH | `/rest/v1/:table?col=eq.val` | Update |
| DELETE | `/rest/v1/:table?col=eq.val` | Delete |
| POST | `/rest/v1/rpc/:fn` | Panggil fungsi |

Filter didukung: `eq neq gt gte lt lte like ilike is in or`,
`order=col.asc,other.desc`, `limit`, `offset`, header `Range`,
`Accept: application/vnd.pgrst.object+json` (single).

Relasi bertingkat:

```
GET /rest/v1/businesses?select=*,business_slugs(slug,is_current)
GET /rest/v1/cards?select=*,businesses(name),resellers(name)
GET /rest/v1/cards?select=...,businesses(id,name,status,business_slugs(slug,is_current))
```

### RPC

Publik: `validate_card_for_activation`, `resolve_card_for_redirect`,
`get_business_by_slug`, `get_profile_links`, `record_interaction`.

Autentikasi: `ensure_account_exists`, `claim_card_for_owner`,
`create_business_for_owner`, `create_business_slug`,
`get_my_reseller_inventory`, `mark_card_sold`, `reverse_unclaimed_sale`,
`configure_owned_card`, `change_business_slug`, `allocate_cards_to_reseller`,
`admin_mark_card_sold`.

### Storage

| Metode | Path | Keterangan |
|---|---|---|
| POST | `/storage/v1/object/business-assets/<user_id>/logos/x.png` | Upload, maks 2MB, JPEG/PNG/WebP/GIF |
| GET | `/storage/v1/object/public/business-assets/<path>` | Baca publik, cache 1 tahun |
| DELETE | `/storage/v1/object/business-assets` | Hapus milik sendiri |

Policy upload sama seperti Supabase: folder pertama harus user id sendiri.

## Keamanan

- **RLS emulation**: `server/db/query.js` `accessFilterFor()` menerapkan
  padanan kebijakan Postgres per tabel. Admin boleh semua; anon hanya
  boleh baca profil publik (`businesses` aktif, `business_slugs` current,
  `profile_links` aktif).
- **SQL injection**: semua nilai lewat prepared statement; nama tabel
  divalidasi whitelist, nama kolom divalidasi `PRAGMA table_info`.
- **Token**: HMAC-SHA256 atas `base64url(payload)`; kunci `JWT_SECRET`.
  Access token 1 jam, refresh token 30 hari, dirotasi tiap refresh.
- **Password**: `scrypt` (N=16384, r=8, p=1) + salt acak 16 byte.
- **Upload**: hanya MIME gambar, maks 2MB, path disanitasi, folder wajib
  milik user.

## Addendum: hal yang tidak dipindah

| Fitur lama | Status |
|---|---|
| Realtime Supabase | Tidak pernah dipakai frontend; shim menyediakan stub no-op |
| Edge Function `resolve-card-token` | Digantikan RPC `resolve_card_for_redirect` |
| Email confirmation SMTP | Belum ada; `REQUIRE_EMAIL_CONFIRMATION=false` dan link dikirim ke log |
| `card_tokens` table | Tidak dipakai frontend; token kartu diambil dari `cards.id`/`serial` |

## Uji

```bash
npm test                       # server sementara otomatis, 144 uji
node server/test/e2e.js        # butuh server hidup di :3100
node server/test/flow.js       # alur bisnis 20 tahap
node server/test/queries.js    # pola query frontend + injection
node server/test/shim.js       # kontrak shim <-> server
node server/test/xss.js        # escape profil publik
```
