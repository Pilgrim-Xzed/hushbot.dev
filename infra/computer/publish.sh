#!/usr/bin/env bash
# Build infra/computer for linux/amd64, push it, and print the digest-pinned
# reference to build the E2B template or Daytona snapshot from. Plain docker
# CLI; no vendor calls.
set -euo pipefail

if [[ $# -ne 1 ]]; then
  echo "usage: infra/computer/publish.sh <registry>/<namespace>/hush-computer:<tag>" >&2
  exit 1
fi

ref="$1"
context="$(cd "$(dirname "$0")" && pwd)"

# E2B and Daytona sandboxes are x86_64, whatever the build host is.
docker build --platform linux/amd64 -t "$ref" "$context"
docker push "$ref"

# Print the pushed repo digest; the :tag never contains "/", so stripping from
# the last ":" yields the repo even when the registry host carries a port.
# Docker records Docker Hub digests under the short name (xzed/hush-computer).
repo="${ref%:*}"
short="${repo#docker.io/}"
short="${short#index.docker.io/}"
short="${short#library/}"
digest="$(docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$ref" \
  | awk -F@ -v r="$repo" -v s="$short" '$1 == r || $1 == s { print $2; exit }')"
if [[ -z "$digest" ]]; then
  echo "pushed, but found no digest for $repo; read it from the push output above" >&2
  exit 1
fi
echo "pass this image to computer:e2b-template or computer:daytona-snapshot:"
echo "$repo@$digest"
