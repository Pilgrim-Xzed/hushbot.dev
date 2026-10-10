#!/usr/bin/env bash
# Copies one public desktop release into the release store: the bucket
# terraform/releases.tf makes, which the landing page's download link and the
# app's update feed read. The DMG, its checksum, the update zip, its blockmap
# and the channel file come from the releases repository (or, with DIR, from
# a folder that already holds them) and are checked against each other before
# anything is written. The channel file goes up last, so a reader never finds
# a version whose zip is not there yet, and it is the one file that is never
# cached, so a new release shows up at once. Replacing is fine: a rerun writes
# the same bytes. Copying an older release never takes "newest" back from a
# later one. Usage: release-store.sh VERSION [DIR]
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
need gcloud curl shasum python3

version="${1:?usage: release-store.sh VERSION [DIR]}"
version="${version#v}"
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "not a version: $version" >&2; exit 1; }
releases_repo="${RELEASES_REPO:-Pilgrim-Xzed/Hushbot-releases}"

load_config
bucket="$(config releases_bucket)"
[ -n "$bucket" ] || { echo "deploy_config names no releases_bucket; apply terraform/releases.tf first" >&2; exit 1; }
use_project "$(config project_id)"

dmg="Hush-$version-universal.dmg"
zip="Hush-$version-universal.zip"
yml="latest-mac.yml"
files=("$dmg" "$dmg.sha256" "$zip" "$zip.blockmap" "$yml")

dir="${2:-}"
if [ -z "$dir" ]; then
  dir="$(mktemp -d)"
  trap 'rm -rf "$dir"' EXIT
  for name in "${files[@]}"; do
    echo "fetching $name" >&2
    curl -fsSL --retry 5 --retry-delay 5 --retry-all-errors \
      -o "$dir/$name" "https://github.com/$releases_repo/releases/download/v$version/$name"
  done
fi
for name in "${files[@]}"; do
  [ -s "$dir/$name" ] || { echo "missing or empty: $dir/$name" >&2; exit 1; }
done

# The files must agree: the checksum names the DMG, the channel file names
# this version and this zip, and the zip is the one the channel file hashes.
(cd "$dir" && shasum -a 256 -c "$dmg.sha256" >/dev/null) || { echo "$dmg does not match its .sha256" >&2; exit 1; }
grep -q "^version: $version\$" "$dir/$yml" || { echo "$yml does not say version $version" >&2; exit 1; }
grep -q "url: $zip\$" "$dir/$yml" || { echo "$yml does not name $zip" >&2; exit 1; }
python3 - "$dir/$yml" "$dir/$zip" <<'PY' || { echo "$zip does not match the channel file's sha512" >&2; exit 1; }
import base64, hashlib, re, sys
yml, zip_path = sys.argv[1], sys.argv[2]
want = re.search(r"^sha512:\s*(\S+)\s*$", open(yml).read(), re.M).group(1)
digest = hashlib.sha512()
with open(zip_path, "rb") as f:
    for chunk in iter(lambda: f.read(1 << 20), b""):
        digest.update(chunk)
sys.exit(0 if base64.b64encode(digest.digest()).decode() == want else 1)
PY

# Versioned files never change: a year of caching, at Google's edge included.
immutable="public, max-age=31536000, immutable"
put() {
  local name="$1" type="$2" cache="$3"
  shift 3
  gcloud storage cp "$dir/$name" "gs://$bucket/desktop/$name" \
    --content-type="$type" --cache-control="$cache" "$@" >&2
}
put "$dmg" application/x-apple-diskimage "$immutable" --content-disposition="attachment; filename=\"$dmg\""
put "$dmg.sha256" text/plain "$immutable"
put "$zip" application/zip "$immutable" --content-disposition="attachment; filename=\"$zip\""
put "$zip.blockmap" application/octet-stream "$immutable"
# Last, and never cached: it is what says which version is newest. A copy of
# an older release (by hand, or a rerun) adds its files but never takes
# "newest" back from a later one, so the download link only moves forward.
current="$({ gcloud storage cat "gs://$bucket/desktop/$yml" 2>/dev/null || true; } \
  | sed -n 's/^version:[[:space:]]*["'"'"']\{0,1\}\([0-9][0-9.]*\)["'"'"']\{0,1\}[[:space:]]*$/\1/p' | head -n 1 || true)"
if [ -n "$current" ] && [ "$current" != "$version" ] \
  && [ "$(printf '%s\n%s\n' "$current" "$version" | sort -V | tail -n 1)" = "$current" ]; then
  echo "the store already names $current, newer than $version: $yml left as it is" >&2
else
  put "$yml" text/yaml "no-cache, max-age=0"
fi
echo "$(config releases_url)$dmg"
