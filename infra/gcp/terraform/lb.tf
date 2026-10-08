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

# One authorization per hostname: each is a CNAME at the DNS host that stays
# unproxied, so Google can issue and renew the origin certificate.
resource "google_certificate_manager_dns_authorization" "site" {
  # Named before the landing page took this domain; a new name would mean a
  # new CNAME at the DNS host.
  name     = "${var.name}-app"
  location = "global"
  domain   = var.site_hostname
  labels   = local.labels

  depends_on = [google_project_service.enabled["certificatemanager.googleapis.com"]]
}

resource "google_certificate_manager_dns_authorization" "app" {
  name     = "${var.name}-app-host"
  location = "global"
  domain   = var.app_hostname
  labels   = local.labels

  depends_on = [google_project_service.enabled["certificatemanager.googleapis.com"]]
}

locals {
  origin_domains = [var.site_hostname, var.app_hostname]
}

# The origin certificate Cloudflare validates (SSL mode Full (strict)). Its
# name follows its domains, so a change creates the new certificate first,
# moves the map entries to it, and only then deletes the old one; it checks
# its DNS authorizations when created, so create it after their CNAMEs exist.
resource "google_certificate_manager_certificate" "origin" {
  name     = "${var.name}-origin-${substr(sha256(join(",", local.origin_domains)), 0, 8)}"
  location = "global"
  labels   = local.labels

  managed {
    domains = local.origin_domains
    dns_authorizations = [
      google_certificate_manager_dns_authorization.site.id,
      google_certificate_manager_dns_authorization.app.id,
    ]
  }

  lifecycle {
    create_before_destroy = true
  }
}

resource "google_certificate_manager_certificate_map" "app" {
  name   = "${var.name}-certmap"
  labels = local.labels

  depends_on = [google_project_service.enabled["certificatemanager.googleapis.com"]]
}

resource "google_certificate_manager_certificate_map_entry" "site" {
  name         = "${var.name}-site"
  map          = google_certificate_manager_certificate_map.app.name
  certificates = [google_certificate_manager_certificate.origin.id]
  hostname     = var.site_hostname
  labels       = local.labels
}

resource "google_certificate_manager_certificate_map_entry" "app" {
  name         = "${var.name}-app"
  map          = google_certificate_manager_certificate_map.app.name
  certificates = [google_certificate_manager_certificate.origin.id]
  hostname     = var.app_hostname
  labels       = local.labels
}

locals {
  dns_authorization_records = {
    site = google_certificate_manager_dns_authorization.site.dns_resource_record[0]
    app  = google_certificate_manager_dns_authorization.app.dns_resource_record[0]
  }
}
