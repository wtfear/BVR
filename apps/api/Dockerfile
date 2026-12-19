# syntax=docker/dockerfile:1
# Production api image (Slice 4.1, SLICE_4_PLAN, BD-99; C2 §10.1 `ghcr.io/wtfear/bvr-api:<sha>`).
# Build from the repository root:   docker build -f apps/api/Dockerfile -t bvr-api .
# Proof:                            pnpm image:smoke   (tools/image-smoke.mjs)
#
# Three stages: `build` compiles apps/api and its workspace packages with tsc; `prod-deps` installs only the
# production dependencies of @bvr/api and its workspace packages; `runtime` holds compiled JS, those
# dependencies and the SQL migrations, runs as the unprivileged `node` user, and has no pnpm, TypeScript or tests.
# The same image runs the migrations before each deploy (C2 §10.2 step 2):
#   docker run --rm -e MIGRATOR_DATABASE_URL=... <image> node packages/db/dist/cli/migrate.js

# Node 24 LTS on Alpine, pinned by digest (multi-arch index; N-16). Bump the tag and digest together.
ARG NODE_IMAGE=node:24.24.0-alpine3.25@sha256:0b019592717d952c939500c73f855a8441f7b6d0b9ad4b4cdcaf086c7de477c4

FROM ${NODE_IMAGE} AS base
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
# pnpm comes from package.json "packageManager" through corepack, so the image uses the repo's exact pnpm.
RUN corepack enable pnpm
WORKDIR /src
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY tools/mock-printer/package.json tools/mock-printer/
COPY packages/contracts/package.json packages/contracts/
COPY packages/db/package.json packages/db/
COPY packages/fsm/package.json packages/fsm/

FROM base AS build
# The root project ("bvr") brings TypeScript; @bvr/api... brings the api and every workspace package it uses.
RUN pnpm install --frozen-lockfile --filter bvr --filter "@bvr/api..."
COPY tsconfig.base.json ./
COPY packages/ packages/
COPY apps/api/ apps/api/
RUN pnpm exec tsc -b apps/api

FROM base AS prod-deps
RUN pnpm install --frozen-lockfile --prod --filter "@bvr/api..."

FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000
WORKDIR /app
# pnpm's layout: the virtual store in /app/node_modules/.pnpm, per-package node_modules with relative symlinks.
COPY --from=prod-deps /src/node_modules node_modules
COPY --from=prod-deps /src/apps/api/node_modules apps/api/node_modules
COPY --from=prod-deps /src/packages/contracts/node_modules packages/contracts/node_modules
COPY --from=prod-deps /src/packages/db/node_modules packages/db/node_modules
COPY --from=prod-deps /src/packages/fsm/node_modules packages/fsm/node_modules
COPY --from=build /src/apps/api/package.json apps/api/
COPY --from=build /src/apps/api/dist apps/api/dist
COPY --from=build /src/packages/contracts/package.json packages/contracts/
COPY --from=build /src/packages/contracts/dist packages/contracts/dist
COPY --from=build /src/packages/db/package.json packages/db/
COPY --from=build /src/packages/db/dist packages/db/dist
COPY --from=build /src/packages/db/migrations packages/db/migrations
COPY --from=build /src/packages/fsm/package.json packages/fsm/
COPY --from=build /src/packages/fsm/dist packages/fsm/dist
# The dev seed CLI writes PIN-123456 accounts; it refuses production (BD-51), and it is not shipped at all.
# Alpine security fixes released after the pinned base image (busybox CVE-2026-124747, HIGH, fixed in 1.38.0-r12;
# Trivy in CI 2026-12-20). Only these packages, from the image's own Alpine branch; bump the base image to drop it.
RUN apk upgrade --no-cache busybox busybox-binsh ssl_client
# No package managers at runtime: nothing runs them, and the base image's bundled npm carried HIGH CVEs in its own
# node-tar (Trivy 0.77.0, 2026-12-15). Removing npm, npx, corepack and yarn leaves only node.
RUN rm -f packages/db/dist/cli/seed.js packages/db/dist/cli/seed.js.map packages/db/dist/cli/seed.d.ts \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /opt/yarn-v* \
 && rm -f /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg
USER node
EXPOSE 3000
# SIGTERM goes straight to node (no shell in between), which drains in 12 s (C2 §6.2); compose allows 15 s.
CMD ["node", "apps/api/dist/server.js"]
