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
# unproxied, so Google can issue and renew the origin certificate. Names
# follow the hostname, so a new domain never collides with an old one.
locals {
  origin_domains = [var.site_hostname, var.app_hostname]
}

resource "google_certificate_manager_dns_authorization" "host" {
  for_each = toset(local.origin_domains)

  name     = "${var.name}-${substr(sha256(each.key), 0, 8)}"
  location = "global"
  domain   = each.key
  labels   = local.labels

  depends_on = [google_project_service.enabled["certificatemanager.googleapis.com"]]
}

# The origin certificate Cloudflare validates (SSL mode Full (strict)). Its
# name follows its domains, so a change creates the new certificate first,
# moves the map entries to it, and only then deletes the old one; it checks
# its DNS authorizations when created, so create it after their CNAMEs exist.
resource "google_certificate_manager_certificate" "front" {
  name     = "${var.name}-origin-${substr(sha256(join(",", local.origin_domains)), 0, 8)}"
  location = "global"
  labels   = local.labels

  managed {
    domains            = local.origin_domains
    dns_authorizations = [for host in local.origin_domains : google_certificate_manager_dns_authorization.host[host].id]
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

resource "google_certificate_manager_certificate_map_entry" "host" {
  for_each = toset(local.origin_domains)

  name         = "${var.name}-${substr(sha256(each.key), 0, 8)}"
  map          = google_certificate_manager_certificate_map.app.name
  certificates = [google_certificate_manager_certificate.front.id]
  hostname     = each.key
  labels       = local.labels
}

locals {
  dns_authorization_records = {
    site = google_certificate_manager_dns_authorization.host[var.site_hostname].dns_resource_record[0]
    app  = google_certificate_manager_dns_authorization.host[var.app_hostname].dns_resource_record[0]
  }
}

# The pilot's first domain (previous_site_hostname, previous_app_hostname)
# was issued under fixed names. Terraform lets go of it without deleting it,
# so its certificate keeps the old addresses answering through the move.
# Retiring it is by hand (README, "Moving to a new domain").
removed {
  from = google_certificate_manager_dns_authorization.site
  lifecycle {
    destroy = false
  }
}

removed {
  from = google_certificate_manager_dns_authorization.app
  lifecycle {
    destroy = false
  }
}

removed {
  from = google_certificate_manager_certificate.origin
  lifecycle {
    destroy = false
  }
}

removed {
  from = google_certificate_manager_certificate_map_entry.site
  lifecycle {
    destroy = false
  }
}

removed {
  from = google_certificate_manager_certificate_map_entry.app
  lifecycle {
    destroy = false
  }
}
