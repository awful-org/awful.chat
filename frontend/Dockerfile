# Pinned minor: a floating :22-alpine changes what runs on every build with
# no diff to review.
FROM node:22.23-alpine AS base
# pinned major: pnpm 11 changed ignored-build-script handling to a hard error
RUN npm install -g pnpm@10
WORKDIR /app

# The build context is the REPO ROOT, not ./frontend - hence the frontend/
# prefixes below. It is the root so that .git is reachable; see the commit
# section further down. .dockerignore at the root trims the rest back out.
FROM base AS deps
# pnpm-workspace.yaml carries the build-script approvals - without it pnpm
# refuses to run postinstall scripts and the install fails
COPY frontend/package.json frontend/pnpm-lock.yaml frontend/pnpm-workspace.yaml ./
RUN --mount=type=cache,target=/pnpm/store \
    pnpm install --frozen-lockfile --store-dir=/pnpm/store

FROM deps AS builder
COPY frontend/ .

# No instance configuration reaches this build, on purpose: vite would inline
# it, and every instance would then ship different JavaScript from identical
# source, which no published build hash could describe. The relay and SFU
# addresses are written to /config.json at container start instead
# (docker-entrypoint.d/40-awful-config.sh) and read before the app mounts.
#
# Comma/space separated plugin sources (github urls, user/repo[@ref]) fetched
# into plugins/ before the build - see plugins/README.md. Empty = built-ins only.
ARG PLUGIN_SOURCES
# Set to 1 to let an unpinned source (no ref, or an abbreviated sha rather
# than the whole 40-character one) through fetch-plugins.
ARG PLUGIN_SOURCES_ALLOW_UNPINNED

ENV PLUGIN_SOURCES=$PLUGIN_SOURCES
ENV PLUGIN_SOURCES_ALLOW_UNPINNED=$PLUGIN_SOURCES_ALLOW_UNPINNED

RUN node scripts/fetch-plugins.mjs

# The repository and commit this image is built from, which pre-1.0 is the
# only identity it has - package.json is 0.0.0 on purpose. node:alpine ships
# no git binary, so scripts/git-commit.mjs reads the refs directly. WORKDIR is
# /app and holds the frontend, so /.git is the repo root's .git exactly as
# ../.git is in a checkout: one code path, both places.
#
# Mount only for the build: revision changes don't invalidate plugin fetch,
# and .git/config (potentially credentialed) never lands in an image layer.
RUN --mount=type=bind,source=.git,target=/.git pnpm build

# A gzip -9 copy beside each script and stylesheet, which nginx serves as is
# (gzip_static) instead of compressing every request at level 1. Here, not in
# `pnpm build`: the copies are for this image's nginx, and dist/ itself stays
# what the reproducibility check hashes. See scripts/precompress.mjs for what
# is left out (index.html, JSON) and why.
# Keep the large, rarely changing audio models in their own runtime layer.
# An ordinary UI update then ships only the rest of dist, not the same
# worklet, WASM and model archive (including their compressed copies).
RUN node scripts/precompress.mjs dist \
    && mkdir -p audio/assets \
    && mv dist/audio-worklet.js* audio/ \
    && mv dist/assets/df_bg-*.wasm* dist/assets/DeepFilterNet3_*.gz audio/assets/

# Pinned minor: a floating :alpine changes what runs on every build with no
# diff to review.
FROM nginx:1.30-alpine-slim AS runner
# jq: docker-entrypoint.d/41-awful-whats-new.sh trims GitHub's answer to the
# few fields Settings > What's new shows.
RUN apk add --no-cache jq
# frontend/ prefixes here too: the context is the repo root (see the top of
# this file). Only the --from=builder copies below are relative to the image.
COPY --from=builder /app/audio/ /usr/share/nginx/html/
COPY frontend/nginx.conf /etc/nginx/conf.d/default.conf
# The /qs and /qc link cards, put in use at start by 42-awful-cards.sh.
COPY frontend/nginx-cards/ /etc/nginx/awful-cards/
# nginx runs everything here before it starts, which is where /config.json
# gets written from the container's environment.
COPY frontend/docker-entrypoint.d/ /docker-entrypoint.d/
COPY --from=builder /app/dist /usr/share/nginx/html

EXPOSE 80

CMD ["nginx", "-g", "daemon off;"]
