#!/usr/bin/env bash
# Read-only checks before provisioning or inviting users: billing, the GKE
# free-tier credit (one cluster per billing account), and resources already
# charging this project. Usage: preflight.sh [project-id]
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
need gcloud

project="${1:-$(active_project)}"
[ -n "$project" ] || { echo "usage: preflight.sh <project-id>" >&2; exit 1; }
use_project "$project"
echo "## project $project (as $(gcloud config get-value account 2>/dev/null))"

# Free, and needed to even ask about billing.
gcloud services enable cloudbilling.googleapis.com --project "$project" >/dev/null 2>&1 || true

billing_name="$(gcloud billing projects describe "$project" --format='value(billingAccountName)' 2>/dev/null || true)"
billing_on="$(gcloud billing projects describe "$project" --format='value(billingEnabled)' 2>/dev/null || true)"
echo "billing enabled: ${billing_on:-unknown}  account: ${billing_name:-none}"
[ "$billing_on" = "True" ] || { echo "stop: enable billing first" >&2; exit 1; }

account="${billing_name#billingAccounts/}"
echo
echo "## GKE clusters on billing account $account (the \$74.40/month credit covers one)"
clusters=0
unknown=0
err="$(mktemp)"
trap 'rm -f "$err"' EXIT
projects="$(gcloud billing projects list --billing-account="$account" --format='value(projectId)')" \
  || { echo "stop: cannot list the projects on billing account $account" >&2; exit 1; }
for p in $projects; do
  # Bill the check to the inspected project: there, SERVICE_DISABLED really
  # means no clusters; any other failure means the answer is unknown.
  while IFS=$'\t' read -r name location mode; do
    [ -n "$name" ] || continue
    if [ "$name" = "UNKNOWN" ]; then
      echo "  $p: could not list clusters"
      unknown=$((unknown + 1))
      continue
    fi
    echo "  $p: $name ($location, $mode)"
    clusters=$((clusters + 1))
  done < <(gcloud container clusters list --project "$p" --billing-project "$p" \
    --format='value(name,location,autopilot.enabled)' 2>"$err" || { grep -qE 'SERVICE_DISABLED|has not been used in project' "$err" || echo "UNKNOWN"; })
done
echo "  clusters found: $clusters (0 before provisioning means the credit is free to use)"
if [ "$unknown" -gt 0 ]; then
  echo "stop: $unknown project(s) could not be checked; verify the GKE credit by hand" >&2
  exit 1
fi

echo
echo "## resources already charging $project"
echo "- Cloud SQL (stopped instances still pay for storage and addresses):"
gcloud sql instances list --project "$project" --format='table[no-heading](name,region,settings.tier,state)' 2>/dev/null | sed 's/^/    /' || true
echo "- GKE clusters:"
gcloud container clusters list --project "$project" --format='table[no-heading](name,location,status)' 2>/dev/null | sed 's/^/    /' || true
echo "- Compute instances:"
gcloud compute instances list --project "$project" --format='table[no-heading](name,zone,status)' 2>/dev/null | sed 's/^/    /' || true
echo "- Disks:"
gcloud compute disks list --project "$project" --format='table[no-heading](name,zone,sizeGb,users.len())' 2>/dev/null | sed 's/^/    /' || true
echo "- Reserved addresses:"
gcloud compute addresses list --project "$project" --format='table[no-heading](name,region,status)' 2>/dev/null | sed 's/^/    /' || true
echo "- Forwarding rules (load balancers):"
gcloud compute forwarding-rules list --project "$project" --format='table[no-heading](name,region,IPAddress)' 2>/dev/null | sed 's/^/    /' || true
echo "- NAT routers:"
gcloud compute routers list --project "$project" --format='table[no-heading](name,region)' 2>/dev/null | sed 's/^/    /' || true
echo "- Buckets:"
gcloud storage buckets list --project "$project" --format='value(name,location)' 2>/dev/null | sed 's/^/    /' || true

echo
echo "## checks that need a person"
echo "- Tax: the budget is \$140 including tax; the \$110 service estimate is before tax."
echo "- Region: every regional resource above should be in us-central1."
echo "- Anything listed under 'already charging' that is not Hush belongs in another project."
