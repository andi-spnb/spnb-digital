# ============================================================
# SPNB DIGITAL - image produksi
# Node 22 dibutuhkan karena server memakai modul bawaan `node:sqlite`.
# ============================================================
FROM node:22-alpine AS base

ENV NODE_ENV=production
WORKDIR /app

# su-exec dipakai entrypoint untuk menurunkan hak akses ke user `node`
RUN apk add --no-cache su-exec

# Hanya manifest yang dibutuhkan untuk memasang dependency
COPY package.json package-lock.json* ./
RUN npm install --omit=dev --no-audit --no-fund \
    && npm cache clean --force

# Salin aplikasi (folder data di-exclude lewat .dockerignore)
COPY . .

# Folder data bawaan (dipakai bila volume belum terpasang)
RUN mkdir -p /app/server/data/uploads /app/server/data \
    && chown -R node:node /app/server/data \
    && chmod +x /app/docker-entrypoint.sh

EXPOSE 3000

# Healthcheck memakai endpoint bawaan server
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server/server.js"]
ENTRYPOINT ["/app/docker-entrypoint.sh"]
