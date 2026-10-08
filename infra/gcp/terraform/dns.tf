# Optional Cloud DNS zone for the app's domain. Without it, add the records
# from the `dns_records` output at whichever provider holds the domain.

locals {
  manage_dns = var.dns_zone_domain != ""
  dns_name   = "${trimsuffix(var.dns_zone_domain, ".")}."
}

resource "google_dns_managed_zone" "app" {
  count = local.manage_dns ? 1 : 0

  name        = "${var.name}-zone"
  dns_name    = local.dns_name
  description = "Hush pilot"
  visibility  = "public"
  labels      = local.labels

  dnssec_config {
    state = "on"
  }

  depends_on = [google_project_service.enabled["dns.googleapis.com"]]
}

resource "google_dns_record_set" "host" {
  for_each = local.manage_dns ? toset([var.site_hostname, var.app_hostname]) : toset([])

  managed_zone = google_dns_managed_zone.app[0].name
  name         = "${each.value}."
  type         = "A"
  ttl          = 300
  rrdatas      = [google_compute_global_address.ingress.address]
}

resource "google_dns_record_set" "certificate_authorization" {
  for_each = local.manage_dns ? local.dns_authorization_records : {}

  managed_zone = google_dns_managed_zone.app[0].name
  name         = each.value.name
  type         = each.value.type
  ttl          = 300
  rrdatas      = [each.value.data]
}
