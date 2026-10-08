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

variable "app_hostname" {
  description = "The HTTPS hostname the web app and API are served on, for example app.example.com."
  type        = string

  validation {
    condition     = can(regex("^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$", var.app_hostname))
    error_message = "app_hostname must be a lowercase DNS hostname without a trailing dot."
  }
}

variable "dns_zone_domain" {
  description = "Set to a domain (for example example.com) to host it in Cloud DNS and publish the app and certificate records there. Empty: the records are printed as outputs for another DNS provider."
  type        = string
  default     = ""

  validation {
    condition     = var.dns_zone_domain == "" || endswith(var.app_hostname, ".${trimsuffix(var.dns_zone_domain, ".")}")
    error_message = "app_hostname must be inside dns_zone_domain."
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
  description = "The monthly budget the alerts are measured against."
  type        = number
  default     = 140
}

variable "budget_alert_usd" {
  description = "Dollar marks that trigger actual-spend and forecast alerts."
  type        = list(number)
  default     = [80, 100, 120]
}

variable "budget_alert_emails" {
  description = "Addresses that receive budget alerts. Operators only; never user data."
  type        = list(string)
  default     = []
}
