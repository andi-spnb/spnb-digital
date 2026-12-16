# SPNB DIGITAL - Panduan Deploy ke VPS

Dokumen ini menggantikan panduan Supabase + Vercel. Aplikasi kini
sepenuhnya berjalan di VPS sendiri: Express + SQLite + file upload lokal.

## Ringkasan

| Sebelum | Sesudah |
|---|---|
| Frontend di Vercel | Express menyajikan frontend dan API |
| Auth + DB di Supabase | `server/auth` + SQLite di `/data/spnb.sqlite` |
| Storage Supabase | File di `/data/uploads/business-assets` |
| Edge Function `resolve-card-token` | RPC `resolve_card_for_redirect` |

Tidak ada data lama yang dimigrasikan: semua kartu dicetak ulang dengan
URL baru (`card.spnbdigital.id`).

## 1. Siapkan VPS

Prasyarat: Docker + Dokploy terpasang di VPS `43.157.209.221`,
panel di `https://panel.spnbdigital.id`.

DNS: arahkan `card.spnbdigital.id` (A record) ke `43.157.209.221`.

## 2. Push repository

```bash
git add .
git commit -m "Self-hosted backend"
git push origin master
```

## 3. Buat aplikasi di Dokploy

1. **Create Project** → nama `spnb-digital`.
2. **Create Application** → provider GitHub → repo `andi-spnb/spnb-digital`
   → branch `master`.
3. Tab **Build**:
   - Build Type: `Dockerfile`
   - Dockerfile Path: `Dockerfile`
4. Tab **Environment**, tambahkan:

```env
NODE_ENV=production
PORT=3000
PUBLIC_URL=https://card.spnbdigital.id
JWT_SECRET=<openssl rand -hex 32>
DB_PATH=/data/spnb.sqlite
UPLOAD_DIR=/data/uploads
REQUIRE_EMAIL_CONFIRMATION=false
EXPOSE_CONFIRM_LINK=false
ADMIN_EMAIL=admin@spnbdigital.id
ADMIN_PASSWORD=<password kuat>
ADMIN_NAME=Administrator
REFRESH_TTL_SEC=2592000
ACCESS_TOKEN_TTL_SEC=3600
```

5. Tab **Mounts** → tambahkan volume:
   - Mount Path: `/data`
   - Name: `spnb-data`
6. Tab **Domains** → `card.spnbdigital.id`, Container Port `3000`,
   aktifkan HTTPS (Let's Encrypt).
7. **Deploy**.

## 4. Akun admin

Akun admin dibuat **otomatis saat server start**, memakai `ADMIN_EMAIL` +
`ADMIN_PASSWORD` dari tab Environment. Tidak perlu langkah manual: begitu
container hidup, akun langsung bisa dipakai login. Akun yang sudah ada
tidak diubah (password lama tetap berlaku).

Reset password (misalnya lupa password):

```bash
# 1. Ubah ADMIN_PASSWORD di tab Environment Dokploy
# 2. Deploy ulang, atau jalankan langsung di container:
docker exec -it spnb-digital env ADMIN_FORCE_PASSWORD=true node server/db/create-admin.js
```

Membuat/mengubah akun secara manual tanpa restart:

```bash
docker exec -it spnb-digital node server/db/create-admin.js
```

## 5. Verifikasi

```bash
curl https://card.spnbdigital.id/api/health
# {"status":"ok","app":"SPNB DIGITAL",...}
```

Lalu buka `https://card.spnbdigital.id/#/login` dan masuk dengan akun admin.

## 6. Alur kerja kartu

```
Admin buat batch          → admin_stock
Admin distribusi reseller → reseller_stock
Reseller tandai terjual   → sold_unclaimed
Pembeli scan QR, aktivasi → claimed
```

QR/NFC mengarah ke `https://card.spnbdigital.id/#/c/<token>`; token adalah
`cards.id` atau `cards.serial`, keduanya diterima
`resolve_card_for_redirect`.

## 7. Backup

Database dan upload berada di volume `spnb-data`. Backup harian:

```bash
docker run --rm -v spnb-data:/data -v /backup:/backup alpine \
  tar czf /backup/spnb-$(date +%F).tar.gz -C /data .
```

Simpan `/backup` di luar VPS (S3, rsync, atau unduh manual).

Restore:

```bash
docker compose down
docker run --rm -v spnb-data:/data -v /backup:/backup alpine \
  tar xzf /backup/spnb-2026-12-16.tar.gz -C /data
docker compose up -d
```

## 8. Update aplikasi

Dokploy → Application → **Deploy** (atau push ke `master` bila auto-deploy
aktif). Migrasi bersifat idempotent, jadi aman berjalan berulang.
Data di `/data` tidak tersentuh karena berada di volume terpisah.

## 9. Troubleshooting

| Gejala | Penyebab | Perbaikan |
|---|---|---|
| Container restart terus | `JWT_SECRET` kosong/<16 karakter | Set `JWT_SECRET`, server menolak start di production |
| 502 dari Dokploy | Container belum siap / port salah | Pastikan `PORT=3000` dan Container Port di domain `3000` |
| Container langsung mati (exit 1) | Volume `/data` milik root, user `node` (uid 1000) tak bisa menulis | Image memakai `docker-entrypoint.sh` yang `chown /data` otomatis; pastikan versi image terbaru sudah di-deploy |
| Butuh diagnosis cepat | - | `docker exec -it <container> node server/doctor.js` |
| Login selalu gagal | Admin belum dibuat | Otomatis dari env saat start; manual: `docker exec -it spnb-digital node server/db/create-admin.js` |
| Login gagal, lupa password | - | Set `ADMIN_PASSWORD` baru lalu jalankan `docker exec -it spnb-digital env ADMIN_FORCE_PASSWORD=true node server/db/create-admin.js` |
| Upload gambar 403 | Path bukan diawali user id | Frontend sudah memakai `<user_id>/logos/...`; jangan ubah manual |
| Data hilang setelah deploy | Volume tidak terpasang | Pastikan mount `/data` ada dan `DB_PATH=/data/spnb.sqlite` |
| `SQLite is an experimental feature` | Peringatan Node 22 | Normal, bukan error |

## 10. Pengujian sebelum rilis

```bash
npm test                       # 165 uji API
node server/test/ui.js         # 24 uji DOM
node server/test/ui-login.js   # 14 uji login browser
```

## 11. Bila container mati (domain 502)

Jalankan di Terminal Dokploy pada server:

```bash
# 1. Lihat nama container dan statusnya
docker ps -a --format '{{.Names}}\t{{.Status}}\t{{.Ports}}'

# 2. Baca alasan container berhenti
docker logs --tail 100 <nama-container>

# 3. Diagnosis lengkap dari dalam image
docker run --rm -e NODE_ENV=production -e JWT_SECRET=cek -e DB_PATH=/data/spnb.sqlite \
  -v spnb-data:/data <nama-image> node server/doctor.js
```

Penyebab 502 yang paling sering di Dokploy: volume `/data` dibuat oleh
Docker sebagai milik `root`, sedangkan proses Node berjalan sebagai user
`node` (uid 1000), sehingga SQLite tidak bisa membuat file dan container
langsung exit. Image sudah memakai `docker-entrypoint.sh` yang memperbaiki
kepemilikan folder itu otomatis saat start.

## 12. Pengujian terhadap server produksi

```bash
E2E_BASE=https://card.spnbdigital.id npm run test:e2e
```

Terhadap server produksi:

```bash
E2E_BASE=https://card.spnbdigital.id npm run test:e2e
```
