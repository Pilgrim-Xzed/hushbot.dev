#!/usr/bin/env bash
# One-time: the APIs Terraform needs to start, and the bucket its state lives
# in. Safe to rerun. Usage: bootstrap.sh <project-id> [region]
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
need gcloud terraform

project="${1:?usage: bootstrap.sh <project-id> [region]}"
region="${2:-us-central1}"
bucket="tfstate-${project}"
use_project "$project"
gcloud services enable cloudbilling.googleapis.com --project "$project" >/dev/null 2>&1 || true

echo "project: $project"
echo "region:  $region"
echo "account: $(gcloud config get-value account 2>/dev/null)"

billing="$(gcloud billing projects describe "$project" --format='value(billingEnabled)' 2>/dev/null || true)"
if [ "$billing" != "True" ]; then
  echo "billing is not enabled on $project; link a billing account first:" >&2
  echo "  gcloud billing projects link $project --billing-account=XXXXXX-XXXXXX-XXXXXX" >&2
  exit 1
fi

gcloud services enable \
  cloudbilling.googleapis.com \
  cloudresourcemanager.googleapis.com \
  serviceusage.googleapis.com \
  storage.googleapis.com \
  iam.googleapis.com \
  --project "$project"

if gcloud storage buckets describe "gs://$bucket" --project "$project" >/dev/null 2>&1; then
  echo "state bucket exists: gs://$bucket"
else
  gcloud storage buckets create "gs://$bucket" \
    --project "$project" \
    --location "$region" \
    --uniform-bucket-level-access \
    --public-access-prevention
  gcloud storage buckets update "gs://$bucket" --versioning
  echo "created state bucket: gs://$bucket"
fi

backend="$TF_DIR/backend.hcl"
if [ ! -f "$backend" ]; then
  printf 'bucket = "%s"\nprefix = "hush-pilot"\n' "$bucket" > "$backend"
  echo "wrote $backend"
fi

echo
echo "next:"
echo "  cp $TF_DIR/terraform.tfvars.example $TF_DIR/terraform.tfvars   # then edit"
echo "  terraform -chdir=$TF_DIR init -backend-config=backend.hcl"
echo "  terraform -chdir=$TF_DIR plan"
