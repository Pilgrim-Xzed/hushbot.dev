# syntax=docker/dockerfile:1.7
# The landing page (apps/site), built with Vite and served as static files by
# unprivileged nginx (uid 101, port 8080, writes only under /tmp). Build from
# the repository root:
#
#   docker build -f infra/site/Dockerfile --platform linux/amd64 -t hush/site:dev .

ARG NODE_IMAGE=node:24-bookworm-slim
ARG NGINX_IMAGE=nginxinc/nginx-unprivileged:1.30.4-alpine@sha256:adf5042a17f4ecdd200c595fa9ffd1be37efb18f89a830bd1a00e4ab4d59d42c

FROM ${NODE_IMAGE} AS build
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    CI=1
RUN npm install --global pnpm@9.15.0
WORKDIR /app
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
    pnpm install --frozen-lockfile --filter "@hush/site..."
COPY packages/contracts packages/contracts
COPY apps/web/public apps/web/public
COPY apps/web/src/tokens.css apps/web/src/fonts.css apps/web/src/
# The changelog page renders the desktop app's curated release notes.
COPY apps/desktop/CHANGELOG.md apps/desktop/
COPY apps/desktop/scripts/changelog.mjs apps/desktop/scripts/changelog.d.mts apps/desktop/scripts/
COPY apps/desktop/src/whats-new.ts apps/desktop/src/
COPY apps/site apps/site
# The app's https origin and the version the release store publishes (empty until
# the first release) turn Download for Mac into a link to the stable download
# address and mark which changelog sections are out; without both, "Coming soon".
ARG HUSH_APP_ORIGIN=""
ARG HUSH_PUBLISHED_VERSION=""
RUN pnpm --filter @hush/site build

FROM ${NGINX_IMAGE}
# One worker fits the pod's 50m CPU (auto would start one per node CPU), and
# the main log keeps warnings only.
USER root
RUN sed -i -e 's/^worker_processes .*/worker_processes 1;/' \
      -e 's|^error_log .*|error_log /var/log/nginx/error.log warn;|' /etc/nginx/nginx.conf \
  && grep -q '^worker_processes 1;' /etc/nginx/nginx.conf
USER 101
COPY infra/site/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/apps/site/dist /usr/share/nginx/html
EXPOSE 8080
