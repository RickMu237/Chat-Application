# ─────────────────────────────────────────────────────────────────────
# Chat Platform — single image that runs the API and the worker.
#
#   docker compose up --build     (recommended — includes PostgreSQL)
#   docker build -t chat-platform .
# ─────────────────────────────────────────────────────────────────────
FROM node:20-bookworm-slim AS base

# argon2 ships prebuilt binaries for linux/amd64 and linux/arm64; the toolchain
# below is only used when a prebuilt binary is unavailable. OpenSSL and
# ca-certificates are needed for TLS to a hosted PostgreSQL (e.g. Supabase).
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ ca-certificates openssl \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# ── dependencies (cached layer) ─────────────────────────────────────
COPY package.json package-lock.json ./
RUN npm ci

# ── source ──────────────────────────────────────────────────────────
COPY tsconfig.json ./
COPY prisma ./prisma
COPY apps ./apps
COPY packages ./packages
COPY client ./client
COPY scripts ./scripts
COPY docs ./docs
COPY supabase ./supabase
COPY .env.example ./

# ── Prisma client + web client ──────────────────────────────────────
RUN npx prisma generate \
 && node scripts/build-client.mjs

# ── runtime ─────────────────────────────────────────────────────────
ENV NODE_ENV=production \
    DATA_DIR=/data \
    PORT=3000

RUN mkdir -p /data/uploads && chown -R node:node /data
VOLUME ["/data"]

USER node
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# entrypoint applies migrations, then starts the API. The worker service in
# docker-compose.yml overrides the command.
COPY --chown=node:node docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh
ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["api"]
