provider "google" {
  project = var.project_id
  region  = var.region
  zone    = var.zone

  # The user-project header the billing-account APIs need when the gcloud
  # quota project differs from the target project.
  user_project_override = true
  billing_project       = var.project_id

  default_labels = local.labels
}
