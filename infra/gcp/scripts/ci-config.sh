#!/usr/bin/env bash
# Publishes Terraform's deploy_config as the HUSH_DEPLOY_CONFIG repository
# variable that .github/workflows/dev.yml deploys with. Rerun after any apply
# that changes it. Identifiers only, nothing secret. Usage: ci-config.sh OWNER/REPO
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
need gh python3

repo="${1:?usage: ci-config.sh OWNER/REPO}"
unset HUSH_DEPLOY_CONFIG
load_config
if [ -z "$(config workload_identity_provider)" ]; then
  echo "no CI identity yet: set github_repository_id in terraform.tfvars and apply" >&2
  exit 1
fi

printf '%s' "$HUSH_DEPLOY_CONFIG" \
  | python3 -c 'import json, sys; print(json.dumps(json.load(sys.stdin), separators=(",", ":")))' \
  | gh variable set HUSH_DEPLOY_CONFIG --repo "$repo"
echo "set HUSH_DEPLOY_CONFIG on $repo"
