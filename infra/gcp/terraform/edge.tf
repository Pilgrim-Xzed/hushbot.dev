# Cloudflare proxies both hostnames; with cloudflare_only on, this Cloud Armor
# policy, attached to every backend through ../k8s/20-gateway.yaml, makes it
# the only way in. Turn it on after the records are proxied and answering, or
# the site goes dark. New projects have no Cloud Armor quota: request
# SECURITY_POLICIES >= 1 and SECURITY_POLICY_RULES >= 3 first. Health checks
# do not pass through it. The origin address is IPv4 only, so Cloudflare
# reaches it from IPv4 sources alone.

resource "google_compute_security_policy" "edge" {
  count = var.cloudflare_only ? 1 : 0

  name        = "${var.name}-edge"
  description = "Admits only Cloudflare's proxy"
  type        = "CLOUD_ARMOR"

  # A rule holds at most ten ranges.
  dynamic "rule" {
    for_each = chunklist(var.cloudflare_ipv4_ranges, 10)
    content {
      action      = "allow"
      priority    = 1000 + rule.key
      description = "Cloudflare proxy ranges"

      match {
        versioned_expr = "SRC_IPS_V1"
        config {
          src_ip_ranges = rule.value
        }
      }
    }
  }

  rule {
    action      = "deny(403)"
    priority    = 2147483647
    description = "Everything else"

    match {
      versioned_expr = "SRC_IPS_V1"
      config {
        src_ip_ranges = ["*"]
      }
    }
  }

  depends_on = [google_project_service.enabled["compute.googleapis.com"]]
}
