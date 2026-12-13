# mediasoup's Linux 7 prebuild needs glibc >= 2.38 and CXXABI_1.3.15.
# Use the same runtime libraries for its install-time check and production.
FROM node:22.23-trixie-slim AS runtime
FROM runtime AS base
WORKDIR /app

# mediasoup native build deps (needed if prebuilt binary is unavailable)
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 python3-pip make g++ \
 && rm -rf /var/lib/apt/lists/*

FROM base AS deps
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund

# Keep the native worker from npm ci. Prune independently of source edits
# and without running install scripts a second time.
FROM deps AS production
RUN npm prune --omit=dev --ignore-scripts --no-audit --no-fund

FROM deps AS builder
COPY tsconfig.json *.ts ./
RUN npm run build

FROM runtime AS runner
WORKDIR /app

# Create non-root user to avoid running node and mediasoup native worker as
# root. The RTC port range (61000-61499 by default) is above 1024 so a non-root
# user can bind it.
RUN useradd --create-home --no-log-init sfu && chown -R sfu:sfu /app

COPY --from=production /app/node_modules ./node_modules
COPY package.json ./
COPY --from=builder /app/dist ./dist

EXPOSE 3000

ENV NODE_ENV=production

USER sfu

# Exercise the actual pruned image, including native linking and permissions.
RUN node -e "require('mediasoup').createWorker().then(w => w.close())"

CMD ["node", "dist/index.js"]
