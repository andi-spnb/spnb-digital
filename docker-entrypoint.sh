#!/bin/sh
# ============================================================
# SPNB DIGITAL - entrypoint container
#
# Dokploy/Docker membuat volume `/data` sebagai milik root, sedangkan
# proses Node berjalan sebagai user `node` (uid 1000). Tanpa langkah ini,
# SQLite gagal membuat file dan container langsung mati (gejala: 502).
#
# Skrip berjalan sebagai root, memperbaiki kepemilikan folder data,
# lalu menurunkan hak akses ke user `node`.
# ============================================================
set -e

# Folder data diambil dari DB_PATH bila absolut, supaya entrypoint tetap
# benar walau lokasi database diubah lewat environment.
if [ -n "${DB_PATH:-}" ]; then
  case "$DB_PATH" in
    /*) DATA_DIR="$(dirname "$DB_PATH")" ;;
    *)  DATA_DIR="${DATA_DIR:-/data}" ;;
  esac
else
  DATA_DIR="${DATA_DIR:-/data}"
fi

if [ "$(id -u)" = "0" ]; then
  mkdir -p "$DATA_DIR" 2>/dev/null || true
  mkdir -p "$DATA_DIR/uploads" 2>/dev/null || true

  if [ -w "$DATA_DIR" ] || [ "$(id -u)" = "0" ]; then
    # chown hanya bila pemiliknya bukan uid 1000, agar start tidak lambat
    # saat isi volume sudah banyak.
    OWNER="$(stat -c '%u' "$DATA_DIR" 2>/dev/null || echo 0)"
    if [ "$OWNER" != "1000" ]; then
      echo "[entrypoint] memperbaiki kepemilikan $DATA_DIR (uid $OWNER -> 1000)"
      chown -R node:node "$DATA_DIR" 2>/dev/null || \
        echo "[entrypoint] PERINGATAN: gagal chown $DATA_DIR (volume read-only?)"
    else
      # File sisa percobaan sebelumnya bisa tertinggal milik root.
      for f in "$DATA_DIR"/*.sqlite "$DATA_DIR"/*.sqlite-wal "$DATA_DIR"/*.sqlite-shm; do
        [ -e "$f" ] || continue
        [ "$(stat -c '%u' "$f" 2>/dev/null || echo 0)" = "1000" ] || \
          chown node:node "$f" 2>/dev/null || true
      done
    fi
  fi

  if ! id node >/dev/null 2>&1; then
    echo "[entrypoint] user 'node' tidak ada, berjalan sebagai root"
    exec "$@"
  fi

  if command -v su-exec >/dev/null 2>&1; then
    exec su-exec node:node "$@"
  fi

  if command -v setpriv >/dev/null 2>&1; then
    exec setpriv --reuid=1000 --regid=1000 --clear-groups "$@"
  fi

  echo "[entrypoint] PERINGATAN: su-exec/setpriv tidak ada, berjalan sebagai root"
  exec "$@"
fi

exec "$@"
