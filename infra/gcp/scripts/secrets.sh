#!/usr/bin/env bash
# Adds Secret Manager versions for the secrets the API needs. Values are read
# from standard input, never from arguments, so they stay out of shell
# history and process lists. Usage:
#   secrets.sh list                 # which secrets have a version yet
#   secrets.sh set E2B_API_KEY      # prompts (or reads a pipe) for the value
#   secrets.sh unset AI_GATEWAY_API_KEY  # stores an empty line: provider off
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
need gcloud python3
load_config

project="$(config project_id)"
use_project "$project"
secret_id() {
  config secret_ids | python3 -c 'import json, sys
ids = json.load(sys.stdin)
name = sys.argv[1]
if name not in ids:
    known = ", ".join(sorted(ids))
    sys.exit(f"unknown secret {name}; known: {known}")
print(ids[name])' "$1"
}

case "${1:-}" in
  list)
    config secret_ids | python3 -c 'import json, sys
for name, sid in sorted(json.load(sys.stdin).items()):
    print(f"{name} {sid}")' | while read -r name sid; do
      versions="$(gcloud secrets versions list "$sid" --project "$project" --filter='state=ENABLED' --format='value(name)' 2>/dev/null | wc -l | tr -d ' ')"
      printf '%-22s %-40s %s\n' "$name" "$sid" "$([ "$versions" -gt 0 ] && echo "set ($versions)" || echo "MISSING")"
    done
    ;;
  set)
    name="${2:?usage: secrets.sh set <ENV_NAME>}"
    sid="$(secret_id "$name")"
    if [ -t 0 ]; then
      printf 'value for %s (hidden): ' "$name" >&2
      IFS= read -r -s value
      echo >&2
    else
      IFS= read -r value || [ -n "$value" ]
    fi
    [ -n "$value" ] || { echo "empty value; use 'unset' to turn a provider off" >&2; exit 1; }
    printf '%s' "$value" | gcloud secrets versions add "$sid" --project "$project" --data-file=- >/dev/null
    unset value
    echo "added a version to $sid"
    ;;
  unset)
    name="${2:?usage: secrets.sh unset <ENV_NAME>}"
    sid="$(secret_id "$name")"
    printf '\n' | gcloud secrets versions add "$sid" --project "$project" --data-file=- >/dev/null
    echo "stored an empty line in $sid; the API treats $name as unset"
    ;;
  *)
    sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//'
    exit 1
    ;;
esac
