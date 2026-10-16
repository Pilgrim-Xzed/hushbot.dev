#!/usr/bin/env bash
# Renders the manifests with the deploy config and applies them.
#   deploy.sh credentials            # point kubectl at the cluster
#   deploy.sh context                # the kubectl context name it expects
#   deploy.sh render  <api> [<site>] # write k8s/.rendered without applying
#   deploy.sh migrate <api>          # run the migration job and wait
#   deploy.sh apply   <api> <site>   # roll the API, the landing page and the rest
#   deploy.sh status                 # gateway, certificate, pods, disk
# Images are the references build-push.sh prints.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
need kubectl python3
load_config

ns=hush

# kubectl must be pointed at the pilot cluster, never at whatever context
# happened to be current (gcloud's context names carry project and cluster).
expected_context() {
  echo "gke_$(config project_id)_$(config cluster_location)_$(config cluster_name)"
}

require_context() {
  local expected current
  expected="$(expected_context)"
  current="$(kubectl config current-context 2>/dev/null || true)"
  if [ "$current" != "$expected" ]; then
    echo "kubectl context is '$current', expected '$expected'; run: deploy.sh credentials" >&2
    exit 1
  fi
}

render() {
  local api_image="${1:?API image reference required (from build-push.sh api)}"
  local site_image="${2:-}"
  rm -rf "$RENDER_DIR"
  mkdir -p "$RENDER_DIR/jobs"
  local expr="" moved_site=""
  while IFS='=' read -r key value; do
    [ "$key" != PREVIOUS_SITE_HOSTNAME ] || moved_site="$value"
    # An empty value leaves its line out: an optional setting that is off,
    # such as EDGE_POLICY before cloudflare_only.
    if [ -z "$value" ]; then
      expr+="/__${key}__/d;"
    else
      expr+="s|__${key}__|${value}|g;"
    fi
  done < <(render_values)
  expr+="s|__API_IMAGE__|${api_image}|g;"
  [ -z "$site_image" ] || expr+="s|__SITE_IMAGE__|${site_image}|g;"
  local file
  for file in "$K8S_DIR"/*.yaml "$K8S_DIR"/jobs/*.yaml; do
    # Without a site image (a migration alone) the landing page is left out.
    if [ -z "$site_image" ] && grep -q '__SITE_IMAGE__' "$file"; then continue; fi
    # Without an old landing page address there is nothing to redirect.
    if [ -z "$moved_site" ] && [ "${file##*/}" = 21-moved-site.yaml ]; then continue; fi
    local out="$RENDER_DIR/${file#"$K8S_DIR"/}"
    sed -e "$expr" "$file" > "$out"
  done
  config secret_provider_classes_yaml > "$RENDER_DIR/05-secret-provider-classes.yaml"
  if grep -rn '__[A-Z_]*__' "$RENDER_DIR" >/dev/null; then
    echo "unreplaced tokens:" >&2
    grep -rn '__[A-Z_]*__' "$RENDER_DIR" >&2
    exit 1
  fi
  echo "rendered to $RENDER_DIR"
}

apply_base() {
  kubectl apply -f "$RENDER_DIR/00-namespace.yaml"
  kubectl apply -f "$RENDER_DIR/01-quota.yaml" -f "$RENDER_DIR/02-serviceaccounts.yaml" \
    -f "$RENDER_DIR/03-storageclass.yaml" -f "$RENDER_DIR/04-networkpolicy.yaml" \
    -f "$RENDER_DIR/05-secret-provider-classes.yaml"
}

case "${1:-}" in
  credentials)
    use_project "$(config project_id)"
    eval "$(config get_credentials)"
    kubectl get nodes >/dev/null 2>&1 || true
    kubectl cluster-info | head -1
    ;;
  context)
    expected_context
    ;;
  render)
    render "${2:-}" "${3:-}"
    ;;
  migrate)
    require_context
    render "${2:-}"
    apply_base
    kubectl -n "$ns" delete job hush-migrate --ignore-not-found --wait=true
    kubectl apply -f "$RENDER_DIR/jobs/migrate.yaml"
    if kubectl -n "$ns" wait --for=condition=complete job/hush-migrate --timeout=15m; then
      kubectl -n "$ns" logs job/hush-migrate
      echo "migration complete"
    else
      echo "migration did not complete; its output:" >&2
      kubectl -n "$ns" logs job/hush-migrate >&2 || true
      kubectl -n "$ns" describe job hush-migrate >&2 || true
      exit 1
    fi
    ;;
  apply)
    require_context
    render "${2:-}" "${3:?site image reference required (from build-push.sh site)}"
    apply_base
    kubectl apply -f "$RENDER_DIR/10-api.yaml" -f "$RENDER_DIR/11-site.yaml" \
      -f "$RENDER_DIR/20-gateway.yaml"
    if [ -f "$RENDER_DIR/21-moved-site.yaml" ]; then
      kubectl apply -f "$RENDER_DIR/21-moved-site.yaml"
    else
      kubectl -n "$ns" delete httproute hush-moved-site --ignore-not-found
    fi
    kubectl -n "$ns" rollout status deployment/hush-site --timeout=5m
    kubectl -n "$ns" rollout status statefulset/hush-api --timeout=15m
    ;;
  status)
    require_context
    kubectl -n "$ns" get gateway,httproute,gcpbackendpolicy,healthcheckpolicy 2>/dev/null || true
    kubectl -n "$ns" get statefulset,deployment,pods,pvc,job 2>/dev/null || true
    echo "gateway address: $(kubectl -n "$ns" get gateway hush -o jsonpath='{.status.addresses[0].value}' 2>/dev/null || echo pending)"
    echo "resource usage against the cap:"
    kubectl -n "$ns" describe resourcequota hush-cap 2>/dev/null | sed -n '/Resource/,$p' | sed 's/^/  /'
    ;;
  *)
    sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//'
    exit 1
    ;;
esac
