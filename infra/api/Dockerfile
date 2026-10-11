# syntax=docker/dockerfile:1.7
# Production image for the Hush API: the API, the built web UI it serves on the
# same origin, the generated Prisma client and the Prisma CLI (for
# `migrate deploy`). Build from the repository root:
#
#   docker build -f infra/api/Dockerfile --platform linux/amd64 -t hush/api:dev .
#
# Provider-neutral: nothing here knows about GCP. Secrets arrive as files in
# HUSH_SECRETS_DIR (see entrypoint.sh) or as plain environment variables.

ARG NODE_IMAGE=node:24-bookworm-slim

FROM ${NODE_IMAGE} AS base
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    CI=1
# openssl: Prisma's schema engine links against it. ca-certificates: outbound
# TLS to the model gateway, E2B and other providers. tini: Node must not be
# PID 1, which ignores SIGTERM, so a stopping pod would wait for SIGKILL.
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates tini \
  && rm -rf /var/lib/apt/lists/* \
  && npm install --global pnpm@9.15.0
WORKDIR /app

# Workspace manifests only, so dependency layers survive source edits.
FROM base AS manifests
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/api/package.json apps/api/
COPY apps/desktop/package.json apps/desktop/
COPY apps/egress/package.json apps/egress/
COPY apps/site/package.json apps/site/
COPY apps/web/package.json apps/web/
COPY apps/worker/package.json apps/worker/
COPY packages/adapters/package.json packages/adapters/
COPY packages/contracts/package.json packages/contracts/
COPY packages/core/package.json packages/core/
COPY packages/db/package.json packages/db/

# Build stage: dev dependencies for the API graph and the web app, then the
# Prisma client and the web bundle.
FROM manifests AS build
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --filter "@hush/api..." --filter "@hush/web..."
COPY apps/api apps/api
COPY apps/web apps/web
COPY packages packages
RUN pnpm --filter @hush/db generate \
  && pnpm --filter @hush/web build

# Runtime dependencies only, for the API and its workspace packages.
FROM manifests AS prod-deps
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --prod --filter "@hush/api..."

FROM base AS runtime
ENV NODE_ENV=production \
    HUSH_WEB_DIST=/app/web \
    API_HOST=0.0.0.0 \
    API_PORT=3102
COPY --from=prod-deps --chown=node:node /app /app
COPY --chown=node:node apps/api /app/apps/api
COPY --chown=node:node packages /app/packages
COPY --from=build --chown=node:node /app/packages/db/src/generated /app/packages/db/src/generated
COPY --from=build --chown=node:node /app/apps/web/dist /app/web
COPY --chown=node:node --chmod=0755 infra/api/entrypoint.sh /app/entrypoint.sh
USER node
WORKDIR /app/apps/api
EXPOSE 3102
ENTRYPOINT ["/usr/bin/tini", "--", "/app/entrypoint.sh"]
# tsx is loaded as a module hook, so tini's SIGTERM reaches the server directly.
CMD ["node", "--import", "tsx", "src/index.ts"]
