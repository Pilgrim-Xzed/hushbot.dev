# Deploys from GitHub Actions without a key: the workflow trades its OIDC
# token for this service account through Workload Identity Federation. Only
# the one repository (by numeric id, which survives renames and cannot be
# claimed by someone else) on the one branch gets in. The account can push
# images and apply manifests, nothing else; it never reads Terraform state.

locals {
  ci_enabled = var.github_repository_id != ""
}

resource "google_iam_workload_identity_pool" "github" {
  count = local.ci_enabled ? 1 : 0

  workload_identity_pool_id = "${var.name}-github"
  display_name              = "GitHub deploys"

  depends_on = [google_project_service.enabled["iam.googleapis.com"]]
}

resource "google_iam_workload_identity_pool_provider" "github" {
  count = local.ci_enabled ? 1 : 0

  workload_identity_pool_id          = google_iam_workload_identity_pool.github[0].workload_identity_pool_id
  workload_identity_pool_provider_id = "github"
  display_name                       = "GitHub Actions"

  attribute_mapping = {
    "google.subject"          = "assertion.sub"
    "attribute.repository_id" = "assertion.repository_id"
    "attribute.ref"           = "assertion.ref"
  }

  # Pull requests run with refs/pull/N/merge and never match; neither do
  # other triggers (schedules, comments, workflow_run) that run on the branch.
  attribute_condition = "assertion.repository_id == '${var.github_repository_id}' && assertion.ref == '${var.github_deploy_ref}' && assertion.event_name in ['push', 'workflow_dispatch']"

  oidc {
    issuer_uri = "https://token.actions.githubusercontent.com"
  }
}

resource "google_service_account" "deploy" {
  count = local.ci_enabled ? 1 : 0

  account_id   = "${var.name}-deploy"
  display_name = "Hush CI deploys"
}

resource "google_service_account_iam_member" "deploy_federation" {
  count = local.ci_enabled ? 1 : 0

  service_account_id = google_service_account.deploy[0].name
  role               = "roles/iam.workloadIdentityUser"
  member             = "principalSet://iam.googleapis.com/${google_iam_workload_identity_pool.github[0].name}/attribute.repository_id/${var.github_repository_id}"
}

# Workloads in the cluster (including the CRDs the Gateway and the Secret
# Manager add-on use); no RBAC or cluster administration.
resource "google_project_iam_member" "deploy_gke" {
  count = local.ci_enabled ? 1 : 0

  project = var.project_id
  role    = "roles/container.developer"
  member  = "serviceAccount:${google_service_account.deploy[0].email}"
}

resource "google_artifact_registry_repository_iam_member" "deploy_push" {
  count = local.ci_enabled ? 1 : 0

  project    = var.project_id
  location   = google_artifact_registry_repository.images.location
  repository = google_artifact_registry_repository.images.name
  role       = "roles/artifactregistry.writer"
  member     = "serviceAccount:${google_service_account.deploy[0].email}"
}
