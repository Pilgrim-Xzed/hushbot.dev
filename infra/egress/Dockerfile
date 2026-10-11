# syntax=docker/dockerfile:1.7
# The browser egress proxy (apps/egress): SOCKS5 inside TLS 1.3, so every bot
# browser reaches the internet from one static hush address. Build from the
# repository root:
#
#   docker build -f infra/egress/Dockerfile --platform linux/amd64 -t hush/egress:dev .
#
# Provider-neutral: nothing here knows about GCP. Secrets arrive as files in
# HUSH_SECRETS_DIR (see infra/api/entrypoint.sh): HUSH_EGRESS_SECRET as an
# env-style file, the TLS key and certificate by path (HUSH_EGRESS_TLS_KEY,
# HUSH_EGRESS_TLS_CERT).

ARG NODE_IMAGE=node:24-bookworm-slim

FROM ${NODE_IMAGE} AS base
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    CI=1
# tini: Node must not be PID 1, which ignores SIGTERM, so a stopping container
# would wait for SIGKILL.
RUN apt-get update \
  && apt-get install -y --no-install-recommends tini \
  && rm -rf /var/lib/apt/lists/* \
  && npm install --global pnpm@9.15.0
WORKDIR /app

# Runtime dependencies only (tsx); every workspace manifest so the lockfile
# installs frozen.
FROM base AS prod-deps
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
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --prod --filter "@hush/egress..."

FROM base AS runtime
# Names resolve through c-ares, not libuv's thread pool, so the pool keeps its
# default size.
ENV NODE_ENV=production \
    HUSH_EGRESS_LISTEN_HOST=0.0.0.0 \
    HUSH_EGRESS_LISTEN_PORT=8443
COPY --from=prod-deps --chown=node:node /app /app
COPY --chown=node:node apps/egress /app/apps/egress
COPY --chown=node:node --chmod=0755 infra/api/entrypoint.sh /app/entrypoint.sh
USER node
WORKDIR /app/apps/egress
EXPOSE 8443
ENTRYPOINT ["/usr/bin/tini", "--", "/app/entrypoint.sh"]
# tsx is loaded as a module hook, so tini's SIGTERM reaches the proxy directly.
CMD ["node", "--import", "tsx", "src/index.ts"]
