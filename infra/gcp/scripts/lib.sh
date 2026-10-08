#!/usr/bin/env bash
# Shared helpers for the scripts in this directory. Source, do not run.
set -euo pipefail

# gcloud must never stop to ask (for example to enable an API) inside a script.
export CLOUDSDK_CORE_DISABLE_PROMPTS=1

SCRIPTS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
GCP_DIR="$(cd "$SCRIPTS_DIR/.." && pwd)"
REPO_ROOT="$(cd "$GCP_DIR/../.." && pwd)"
TF_DIR="$GCP_DIR/terraform"
K8S_DIR="$GCP_DIR/k8s"
RENDER_DIR="$K8S_DIR/.rendered"

need() {
  for tool in "$@"; do
    command -v "$tool" >/dev/null 2>&1 || { echo "missing tool: $tool" >&2; exit 1; }
  done
}

# Loads the release scripts' inputs (Terraform's deploy_config output) once.
# CI sets HUSH_DEPLOY_CONFIG itself (scripts/ci-config.sh publishes it), so it
# needs neither Terraform nor its state.
load_config() {
  if [ -z "${HUSH_DEPLOY_CONFIG:-}" ]; then
    need terraform
    HUSH_DEPLOY_CONFIG="$(terraform -chdir="$TF_DIR" output -json deploy_config)"
  fi
  export HUSH_DEPLOY_CONFIG
}

# One field of the config: strings as they are, anything else as JSON.
# Dots reach into maps: config render_values.REGION
config() {
  printf '%s' "$HUSH_DEPLOY_CONFIG" | python3 -c 'import json, sys
value = json.load(sys.stdin)
for key in sys.argv[1].split("."):
    value = value[key]
print(value if isinstance(value, str) else json.dumps(value))' "$1"
}

# All render_values as NAME=value lines (values contain no spaces or quotes).
render_values() {
  config render_values | python3 -c 'import json, sys
for key, value in json.load(sys.stdin).items():
    print(f"{key}={value}")'
}

active_project() {
  gcloud config get-value project 2>/dev/null
}

# Pins every gcloud call to the pilot project. CURRENT_PROJECT overrides a
# stale billing/quota_project in gcloud's config (which makes unrelated
# projects answer PERMISSION_DENIED): user credentials bill the pinned
# project, and CI's service account sends no quota project, which it would
# need extra permission to use.
use_project() {
  export CLOUDSDK_CORE_PROJECT="$1"
  export CLOUDSDK_BILLING_QUOTA_PROJECT=CURRENT_PROJECT
}
