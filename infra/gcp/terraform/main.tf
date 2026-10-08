data "google_project" "this" {
  project_id = var.project_id
}

locals {
  labels = {
    app         = "hush"
    environment = "pilot"
    managed-by  = "terraform"
  }

  # Kubernetes identities the manifests under ../k8s create; IAM below trusts
  # exactly these through Workload Identity Federation for GKE.
  k8s_namespace     = "hush"
  k8s_api_sa        = "hush-api"
  k8s_migrate_sa    = "hush-migrate"
  secrets_mount     = "/var/run/secrets/hush"
  workload_prefix   = "principal://iam.googleapis.com/projects/${data.google_project.this.number}/locations/global/workloadIdentityPools/${var.project_id}.svc.id.goog/subject/ns/${local.k8s_namespace}/sa"
  api_principal     = "${local.workload_prefix}/${local.k8s_api_sa}"
  migrate_principal = "${local.workload_prefix}/${local.k8s_migrate_sa}"
}
