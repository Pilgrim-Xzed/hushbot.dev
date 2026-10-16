variable "project_id" {
  description = "The GCP project that hosts the pilot. Use one dedicated to Hush so the budget measures Hush alone."
  type        = string
}

variable "region" {
  description = "The one region every regional resource lives in."
  type        = string
  default     = "us-central1"
}

variable "zone" {
  description = "The zone for the zonal pieces (Cloud SQL, the screenshot disk, the API pod). Must be in var.region."
  type        = string
  default     = "us-central1-a"

  validation {
    condition     = startswith(var.zone, "${var.region}-")
    error_message = "zone must be a zone of region (for example us-central1-a in us-central1)."
  }
}

variable "name" {
  description = "Prefix for every resource name."
  type        = string
  default     = "hush-pilot"

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{2,20}$", var.name))
    error_message = "name must be 3-21 lowercase letters, digits or hyphens, starting with a letter."
  }
}

variable "site_hostname" {
  description = "The HTTPS hostname of the landing page, for example example.com."
  type        = string

  validation {
    condition     = can(regex("^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$", var.site_hostname))
    error_message = "site_hostname must be a lowercase DNS hostname without a trailing dot."
  }
}

variable "app_hostname" {
  description = "The HTTPS hostname the web app and API share, for example app.example.com."
  type        = string

  validation {
    condition     = can(regex("^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$", var.app_hostname))
    error_message = "app_hostname must be a lowercase DNS hostname without a trailing dot."
  }
}

variable "previous_site_hostname" {
  description = "During a move to a new domain: the landing page's old hostname. It answers with a permanent redirect to site_hostname. Its certificate must already be on the certificate map (lb.tf keeps the one issued before the move). Empty when nothing moved."
  type        = string
  default     = ""

  validation {
    condition     = var.previous_site_hostname == "" || can(regex("^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$", var.previous_site_hostname))
    error_message = "previous_site_hostname must be empty or a lowercase DNS hostname without a trailing dot."
  }
}

variable "previous_app_hostname" {
  description = "During a move to a new domain: the app's old hostname. It keeps serving the app and API, because installed desktop apps and signed-in browsers still use it, until it is emptied. Its certificate must already be on the certificate map. Empty when nothing moved."
  type        = string
  default     = ""

  validation {
    condition     = var.previous_app_hostname == "" || can(regex("^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$", var.previous_app_hostname))
    error_message = "previous_app_hostname must be empty or a lowercase DNS hostname without a trailing dot."
  }
}

variable "dns_zone_domain" {
  description = "Set to a domain (for example example.com) to host it in Cloud DNS and publish the app and certificate records there. Empty: the records are printed as outputs for another DNS provider."
  type        = string
  default     = ""

  validation {
    condition = var.dns_zone_domain == "" || alltrue([
      for host in [var.site_hostname, var.app_hostname] :
      host == trimsuffix(var.dns_zone_domain, ".") || endswith(host, ".${trimsuffix(var.dns_zone_domain, ".")}")
    ])
    error_message = "site_hostname and app_hostname must be inside dns_zone_domain."
  }
}

variable "database_version" {
  description = "Cloud SQL PostgreSQL version. 16 matches infra/compose."
  type        = string
  default     = "POSTGRES_16"
}

variable "database_disk_gb" {
  description = "Cloud SQL SSD size in GiB. Fixed: the instance never grows on its own."
  type        = number
  default     = 20
}

variable "kubectl_authorized_cidrs" {
  description = "CIDRs allowed to reach the cluster's public IP endpoint. Empty keeps it closed; kubectl then uses the DNS endpoint, which authenticates with IAM."
  type        = list(string)
  default     = []
}

variable "cloudflare_only" {
  description = "Refuse every request that does not come through Cloudflare's proxy (a Cloud Armor policy). Turn on only after both hostnames are proxied at Cloudflare (orange cloud) and answer through it."
  type        = bool
  default     = false
}

variable "cloudflare_ipv4_ranges" {
  description = "Cloudflare's published IPv4 ranges (https://www.cloudflare.com/ips-v4/, read 2026-10-08). Refresh when Cloudflare changes them."
  type        = list(string)
  default = [
    "173.245.48.0/20",
    "103.21.244.0/22",
    "103.22.200.0/22",
    "103.31.4.0/22",
    "141.101.64.0/18",
    "108.162.192.0/18",
    "190.93.240.0/20",
    "188.114.96.0/20",
    "197.234.240.0/22",
    "198.41.128.0/17",
    "162.158.0.0/15",
    "104.16.0.0/13",
    "104.24.0.0/14",
    "172.64.0.0/13",
    "131.0.72.0/22",
  ]
}

variable "github_repository_id" {
  description = "Numeric id of the GitHub repository whose workflow deploys (gh api repos/OWNER/NAME --jq .id). Empty: no CI access."
  type        = string
  default     = ""

  validation {
    condition     = can(regex("^[0-9]*$", var.github_repository_id))
    error_message = "github_repository_id is the numeric repository id, not owner/name."
  }
}

variable "github_deploy_ref" {
  description = "The only Git ref allowed to deploy."
  type        = string
  default     = "refs/heads/dev"
}

variable "billing_account_id" {
  description = "Billing account id (XXXXXX-XXXXXX-XXXXXX). Set it to create the budget; the caller needs Billing Account Costs Manager on it."
  type        = string
  default     = ""
}

variable "budget_amount_usd" {
  description = "The monthly budget the alerts are measured against; the pilot must stay under it."
  type        = number
  default     = 170
}

variable "budget_alert_usd" {
  description = "Dollar marks that trigger actual-spend and forecast alerts."
  type        = list(number)
  default     = [100, 140, 160]
}

variable "releases_location" {
  description = "Where the desktop release store (releases.tf) keeps its files; EU sits nearest the first owners, and public objects are served from Google's edge anyway."
  type        = string
  default     = "EU"
}

variable "budget_alert_emails" {
  description = "Addresses that receive budget alerts. Operators only; never user data."
  type        = list(string)
  default     = []
}

variable "egress_region" {
  description = "Region of the browser egress proxy: its static address, subnet and VM. The address hush-egress-1 is reserved here."
  type        = string
  default     = "us-west1"
}

variable "egress_zone" {
  description = "Zone of the egress proxy's VM. Must be in egress_region."
  type        = string
  default     = "us-west1-b"

  validation {
    condition     = startswith(var.egress_zone, "${var.egress_region}-")
    error_message = "egress_zone must be a zone of egress_region (for example us-west1-b in us-west1)."
  }
}

variable "egress_machine_type" {
  description = "Machine type of the egress proxy's VM."
  type        = string
  default     = "e2-small"
}

variable "egress_image" {
  description = "Digest reference of the egress proxy image (scripts/build-push.sh egress prints it). Empty: no VM yet; set it once the egress secrets have versions."
  type        = string
  default     = ""

  validation {
    condition     = var.egress_image == "" || can(regex("^[a-z0-9.-]+/[a-z0-9._/-]+@sha256:[0-9a-f]{64}$", var.egress_image))
    error_message = "egress_image must be a digest reference (REGISTRY/PATH@sha256:...), not a tag."
  }
}
