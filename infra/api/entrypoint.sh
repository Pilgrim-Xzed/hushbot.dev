#!/bin/sh
# Loads secrets mounted as files into the environment, then runs the command.
#
# HUSH_SECRETS_DIR names a directory whose files are secrets, one per file,
# named like environment variables (DATABASE_URL, E2B_API_KEY, ...). Files
# whose names are not env-style are left on disk only (a CA certificate, for
# example, referenced by path from DATABASE_URL). An empty file leaves its
# variable unset, which is how an unused provider stays off. A variable
# already present in the environment wins over the file. Values are never
# printed.
set -eu

dir="${HUSH_SECRETS_DIR:-}"
if [ -n "$dir" ] && [ -d "$dir" ]; then
  for file in "$dir"/*; do
    [ -f "$file" ] || continue
    name=$(basename "$file")
    case "$name" in
      *[!A-Z0-9_]* | [0-9]*) continue ;;
    esac
    if [ -z "$(printenv "$name" 2>/dev/null || true)" ]; then
      value=$(cat "$file")
      [ -n "$value" ] || continue
      export "$name=$value"
    fi
  done
  unset dir file name value
fi

exec "$@"
