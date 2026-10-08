# The HTTPS front door: one global address and one Google-managed certificate,
# authorized through DNS so it is issued before any traffic flows. The load
# balancer itself is declared as a Gateway in ../k8s/20-gateway.yaml, which
# references these by name. Addresses and certificates for a global external
# Application Load Balancer are global resources by nature; they are the only
# pieces of this stack without a region.

resource "google_compute_global_address" "ingress" {
  name         = "${var.name}-ingress"
  address_type = "EXTERNAL"
  ip_version   = "IPV4"

  depends_on = [google_project_service.enabled["compute.googleapis.com"]]
}

resource "google_certificate_manager_dns_authorization" "app" {
  name     = "${var.name}-app"
  location = "global"
  domain   = var.app_hostname
  labels   = local.labels

  depends_on = [google_project_service.enabled["certificatemanager.googleapis.com"]]
}

resource "google_certificate_manager_certificate" "app" {
  name     = "${var.name}-app"
  location = "global"
  labels   = local.labels

  managed {
    domains            = [var.app_hostname]
    dns_authorizations = [google_certificate_manager_dns_authorization.app.id]
  }
}

resource "google_certificate_manager_certificate_map" "app" {
  name   = "${var.name}-certmap"
  labels = local.labels

  depends_on = [google_project_service.enabled["certificatemanager.googleapis.com"]]
}

resource "google_certificate_manager_certificate_map_entry" "app" {
  name         = "${var.name}-app"
  map          = google_certificate_manager_certificate_map.app.name
  certificates = [google_certificate_manager_certificate.app.id]
  hostname     = var.app_hostname
  labels       = local.labels
}

locals {
  dns_authorization_record = google_certificate_manager_dns_authorization.app.dns_resource_record[0]
}
