#!/usr/bin/env bash
# Provisions the browser egress proxy's secrets: an EC P-256 key with a
# ten-year self-signed certificate (CN=hush-egress), the certificate's
# fingerprint, the secret the per-machine passwords derive from, and the
# proxy's address. Each becomes a new Secret Manager version. Values pass
# through files in a private temporary directory, never arguments, and only
# the address and the fingerprint are printed. Running it again replaces all
# of them, so once the proxy has a certificate it wants --rotate. Usage:
#   egress-provision.sh [--rotate]
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
need gcloud openssl python3 terraform
load_config

case "${1:-}" in
  "") rotate="" ;;
  --rotate) rotate=1 ;;
  *) sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac

project="$(config project_id)"
use_project "$project"

# config reads one field of a JSON document; here, Terraform's egress output.
egress_output="$(terraform -chdir="$TF_DIR" output -json egress)"
egress() { HUSH_DEPLOY_CONFIG="$egress_output" config "$1"; }

address="$(egress address)"
if [ -z "$rotate" ]; then
  existing="$(gcloud secrets versions list "$(egress secret_ids.tls_cert)" --project "$project" \
    --filter='state=ENABLED' --limit=1 --format='value(name)')"
  if [ -n "$existing" ]; then
    echo "the egress proxy already has a certificate; --rotate replaces it and every egress secret" >&2
    exit 1
  fi
fi

umask 077
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# A named curve: some OpenSSL builds otherwise write explicit parameters,
# which TLS 1.3 refuses.
openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -pkeyopt ec_param_enc:named_curve \
  -out "$work/key.pem"
openssl req -new -x509 -key "$work/key.pem" -sha256 -days 3653 -subj /CN=hush-egress \
  -out "$work/cert.pem"
fingerprint="$(openssl x509 -in "$work/cert.pem" -outform DER | openssl dgst -sha256 | awk '{print $NF}')"
if ! [[ "$fingerprint" =~ ^[0-9a-f]{64}$ ]]; then
  echo "could not compute the certificate's fingerprint" >&2
  exit 1
fi
openssl rand -hex 32 | tr -d '\n' > "$work/secret"
printf '%s' "$fingerprint" > "$work/fingerprint"
printf '%s' "$address" > "$work/address"

add() {
  gcloud secrets versions add "$(egress "secret_ids.$1")" --project "$project" --data-file="$2" >/dev/null
}

# The proxy's half first: each side reads its secrets only when it starts.
add tls_key "$work/key.pem"
add tls_cert "$work/cert.pem"
add HUSH_EGRESS_SECRET "$work/secret"
add HUSH_EGRESS_FINGERPRINT "$work/fingerprint"
add HUSH_EGRESS_ADDRESS "$work/address"

echo "address:     $address"
echo "fingerprint: $fingerprint"
