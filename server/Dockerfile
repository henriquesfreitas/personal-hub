# ── Stage 1: Build ────────────────────────────────────────────────────────────
FROM node:24.22.1-alpine3.24 AS builder

WORKDIR /app

# Install dependencies reproducibly (BuildKit cache shared with production stage)
COPY package.json package-lock.json ./
RUN --mount=type=cache,id=npm-cache-server,target=/root/.npm,sharing=locked \
    NODE_OPTIONS="--dns-result-order=ipv4first" \
    npm ci --prefer-offline --no-audit --no-fund \
      --fetch-retries=5 --fetch-retry-mintimeout=5000 --fetch-retry-maxtimeout=30000 \
      --fetch-timeout=60000 --maxsockets=8

# Copy only schema and Prisma config before generating the client so migration SQL
# or seed edits don't invalidate this cached layer.
COPY prisma/schema.prisma ./prisma/schema.prisma
COPY prisma.config.ts ./

# Generate Prisma client once (reused in Stage 2)
RUN DATABASE_URL="postgresql://build:build@localhost:5432/build" npx prisma generate

# Copy source and compile directly with tsc (avoids npm run build's duplicate prebuild prisma generate)
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src/
RUN npx tsc --project tsconfig.build.json

# ── Stage 2: Production ──────────────────────────────────────────────────────
FROM node:24.22.1-alpine3.24 AS production

WORKDIR /app

# Security: run as non-root
RUN addgroup -S appgroup && adduser -S appuser -G appgroup

# Install only the locked production dependency tree. Prisma CLI and tsx are
# production dependencies because deploy.sh uses them for migrations and seeding.
COPY package.json package-lock.json ./
RUN --mount=type=cache,id=npm-cache-server,target=/root/.npm,sharing=locked \
    NODE_OPTIONS="--dns-result-order=ipv4first" \
    npm ci --omit=dev --prefer-offline --no-audit --no-fund \
      --fetch-retries=5 --fetch-retry-mintimeout=5000 --fetch-retry-maxtimeout=30000 \
      --fetch-timeout=60000 --maxsockets=8

# Keep this after dependency installation so Prisma changes don't reinstall packages.
COPY prisma ./prisma/
COPY prisma.config.ts ./
# Seed scripts import ../src/lib/create-prisma-client.js when run via tsx in deploy.sh.
# Reuse the Prisma client generated in Stage 1 instead of running prisma generate again.
COPY src/lib/create-prisma-client.ts ./src/lib/create-prisma-client.ts
COPY --from=builder /app/src/generated ./src/generated/

# Copy built output from builder.
# Leave /app owned by root:root (world-readable 0755/0644) instead of running
# `chown -R` in a final layer, which duplicates node_modules in overlayfs (~700 MB)
# and slows image export/unpack. The container runs read-only as non-root appuser.
COPY --from=builder /app/dist ./dist/

USER appuser

EXPOSE 3000

# Health check
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:3000/health || exit 1

CMD ["node", "dist/index.js"]
