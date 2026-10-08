#!/usr/bin/env bash
# Builds one image (api: the app and API; site: the landing page) for
# linux/amd64 from infra/<name>/Dockerfile and pushes it to Artifact Registry.
# Prints its digest reference (repo/<name>@sha256:...) for deploy.sh, so what
# runs is exactly what was built even though tags can move.
# Usage: build-push.sh <api|site> [tag]
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
need gcloud docker git
load_config

name="${1:-}"
case "$name" in
  api | site) ;;
  *) echo "usage: build-push.sh <api|site> [tag]" >&2; exit 1 ;;
esac

repo="$(config image_repository)"
region="$(config region)"
use_project "$(config project_id)"

if [ -n "${2:-}" ]; then
  tag="$2"
else
  tag="$(git -C "$REPO_ROOT" rev-parse --short=12 HEAD 2>/dev/null)" \
    || { echo "no commit to tag the image with; commit first or pass a tag" >&2; exit 1; }
  if [ -n "$(git -C "$REPO_ROOT" status --porcelain)" ]; then
    tag="${tag}-dirty-$(date -u +%Y%m%d%H%M%S)"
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
    --push \
    "$REPO_ROOT" >&2
fi
gcloud artifacts docker images describe "$image" --format='value(image_summary.fully_qualified_digest)'
