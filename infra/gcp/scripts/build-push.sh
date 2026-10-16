#!/usr/bin/env bash
# Builds one image (api: the app and API; site: the landing page; egress: the
# browser egress proxy) for linux/amd64 from infra/<name>/Dockerfile and pushes
# it to Artifact Registry. Prints its digest reference (repo/<name>@sha256:...)
# for deploy.sh (or, for egress, terraform's egress_image), so what runs is
# exactly what was built even though tags can move.
# Usage: build-push.sh <api|site|egress> [tag]
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
need gcloud docker git curl
load_config

name="${1:-}"
case "$name" in
  api | site | egress) ;;
  *) echo "usage: build-push.sh <api|site|egress> [tag]" >&2; exit 1 ;;
esac

repo="$(config image_repository)"
region="$(config region)"
use_project "$(config project_id)"

# The landing page bakes in where the app lives (its Download for Mac link
# points at the app's /desktop/download/mac, which always serves the newest
# release) and which version is published right now, read from the public
# release store's channel file (the bucket terraform/releases.tf makes, which
# scripts/release-store.sh fills); empty before the first release, which keeps
# the button "Coming soon". Both reach Vite as build args (infra/site/Dockerfile).
RELEASES_LATEST="$(config releases_url 2>/dev/null || true)"
RELEASES_LATEST="${RELEASES_LATEST%/}"
[ -n "$RELEASES_LATEST" ] || RELEASES_LATEST="https://github.com/Pilgrim-Xzed/Hushbot-releases/releases/latest/download"
site_args=()
if [ "$name" = site ]; then
  app_origin="https://$(config render_values.APP_HOSTNAME)"
  # Before the first release the channel file is a 404, which is not a failure:
  # the page then builds without a version. Only a published version is stamped.
  published="$({ curl -fsSL --max-time 20 "$RELEASES_LATEST/latest-mac.yml" 2>/dev/null || true; } \
    | sed -n 's/^version:[[:space:]]*["'"'"']\{0,1\}\([0-9][0-9.]*\)["'"'"']\{0,1\}[[:space:]]*$/\1/p' | head -n 1 || true)"
  site_args=(--build-arg "HUSH_APP_ORIGIN=$app_origin" --build-arg "HUSH_PUBLISHED_VERSION=$published")
  echo "site: app origin $app_origin, published version ${published:-none}" >&2
fi

if [ -n "${2:-}" ]; then
  tag="$2"
else
  tag="$(git -C "$REPO_ROOT" rev-parse --short=12 HEAD 2>/dev/null)" \
    || { echo "no commit to tag the image with; commit first or pass a tag" >&2; exit 1; }
  if [ -n "$(git -C "$REPO_ROOT" status --porcelain)" ]; then
    tag="${tag}-dirty-$(date -u +%Y%m%d%H%M%S)"
  fi
  # A new release or a new app address changes the page without a commit;
  # both are part of the tag, so neither reuses a page built for the other.
  if [ "$name" = site ]; then
    [ -z "${published:-}" ] || tag="${tag}-v${published}"
    tag="${tag}-$(printf '%s' "$app_origin" | shasum -a 256 | cut -c1-8)"
  fi
fi

if [ "$name" = api ] && [ ! -d "$REPO_ROOT/packages/db/prisma/migrations" ]; then
  echo "no migration history at packages/db/prisma/migrations; the migration job would apply nothing." >&2
  echo "generate and review it first (see infra/gcp/README.md, 'Database baseline')." >&2
  exit 1
fi

image="$repo/$name:$tag"
gcloud auth configure-docker "${region}-docker.pkg.dev" --quiet >&2
# A commit that was already built (a re-run) is reused, not rebuilt.
if gcloud artifacts docker images describe "$image" >/dev/null 2>&1; then
  echo "already pushed: $image" >&2
else
  docker buildx build \
    --platform linux/amd64 \
    --file "$REPO_ROOT/infra/$name/Dockerfile" \
    --tag "$image" \
    ${site_args[@]+"${site_args[@]}"} \
    --push \
    "$REPO_ROOT" >&2
fi
gcloud artifacts docker images describe "$image" --format='value(image_summary.fully_qualified_digest)'
