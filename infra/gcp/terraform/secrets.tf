# Secret Manager holds every credential, replicated only in var.region. The
# API reads them as files mounted by GKE's Secret Manager add-on; nothing is
# copied into Kubernetes Secrets, manifests or this configuration's inputs.
#
# Terraform writes the two values it generates (the database URL and the
# Cloud SQL server CA). Every other secret gets its versions from the
# operator through scripts/secrets.sh, so provider keys never enter state.
# The HUSH_EGRESS_* ones come from scripts/egress-provision.sh, which also
# writes the egress proxy's TLS key and certificate (egress.tf); the API
# never reads those.

locals {
  operator_secrets = {
    E2B_API_KEY             = "E2B team API key"
    E2B_CONTROL_SECRET      = "Secret the per-machine control tokens derive from (openssl rand -hex 32)"
    AI_GATEWAY_API_KEY      = "Vercel AI Gateway key for the model every bot runs on; an empty line leaves bots without one"
    NEAR_AI_API_KEY         = "No longer read (the gateway replaced NEAR AI); an empty line is enough"
    HUSH_ACCESS_CODE        = "Code required to create an account; an empty line opens sign-up to anyone"
    HUSH_EGRESS_ADDRESS     = "Browser egress proxy as host:port (scripts/egress-provision.sh); empty lines in all three HUSH_EGRESS_* turn egress off"
    HUSH_EGRESS_FINGERPRINT = "SHA-256 of the egress proxy's certificate (scripts/egress-provision.sh)"
    HUSH_EGRESS_SECRET      = "Secret the per-machine egress passwords derive from (scripts/egress-provision.sh)"
    # Connections: the vault key seals owners' third-party tokens; without it no provider is offered.
    HUSH_VAULT_KEY                   = "32 random bytes as hex (openssl rand -hex 32) sealing owners' third-party tokens; rotate only through HUSH_VAULT_KEY_PREVIOUS"
    HUSH_VAULT_KEY_PREVIOUS          = "The vault key being rotated out, read-only; an empty line when no rotation is under way"
    HUSH_X_CLIENT_ID                 = "X OAuth 2.0 client id for Connections; an empty line leaves X off"
    HUSH_X_CLIENT_SECRET             = "X OAuth 2.0 client secret; an empty line leaves X off"
    HUSH_LINKEDIN_CLIENT_ID          = "LinkedIn app client id; an empty line leaves LinkedIn off"
    HUSH_LINKEDIN_CLIENT_SECRET      = "LinkedIn app client secret; an empty line leaves LinkedIn off"
    HUSH_GOOGLE_CLIENT_ID            = "Google OAuth client id for Search Console and GA4; an empty line leaves Google off"
    HUSH_GOOGLE_CLIENT_SECRET        = "Google OAuth client secret; an empty line leaves Google off"
    HUSH_WORDPRESS_COM_CLIENT_ID     = "WordPress.com app client id; an empty line leaves WordPress.com off"
    HUSH_WORDPRESS_COM_CLIENT_SECRET = "WordPress.com app client secret; an empty line leaves WordPress.com off"
    HUSH_GITHUB_APP_ID               = "GitHub App id for site fixes as pull requests; an empty line leaves GitHub off"
    HUSH_GITHUB_APP_SLUG             = "GitHub App slug (its install link); an empty line leaves GitHub off"
    HUSH_GITHUB_PRIVATE_KEY          = "GitHub App private key: the PEM, base64-encoded on one line; an empty line leaves GitHub off"
  }

  managed_secrets = {
    DATABASE_URL = "Cloud SQL connection URL (generated)"
  }

  env_secrets = merge(local.operator_secrets, local.managed_secrets)
}

resource "google_secret_manager_secret" "env" {
  for_each = local.env_secrets

  secret_id = "${var.name}-${lower(replace(each.key, "_", "-"))}"
  labels    = merge(local.labels, { purpose = "env" })

  replication {
    user_managed {
      replicas {
        location = var.region
      }
    }
  }

  depends_on = [google_project_service.enabled["secretmanager.googleapis.com"]]
}

resource "google_secret_manager_secret" "sql_ca" {
  secret_id = "${var.name}-sql-server-ca"
  labels    = merge(local.labels, { purpose = "file" })

  replication {
    user_managed {
      replicas {
        location = var.region
      }
    }
  }

  depends_on = [google_project_service.enabled["secretmanager.googleapis.com"]]
}

resource "google_secret_manager_secret_version" "database_url" {
  secret      = google_secret_manager_secret.env["DATABASE_URL"].id
  secret_data = local.database_url
}

resource "google_secret_manager_secret_version" "sql_ca" {
  secret      = google_secret_manager_secret.sql_ca.id
  secret_data = google_sql_database_instance.pg.server_ca_cert[0].cert
}

# The API's identity reads every secret; the migration job only the database ones.
resource "google_secret_manager_secret_iam_member" "api" {
  for_each = merge(
    { for name, secret in google_secret_manager_secret.env : name => secret.secret_id },
    { SQL_CA = google_secret_manager_secret.sql_ca.secret_id },
  )

  project   = var.project_id
  secret_id = each.value
  role      = "roles/secretmanager.secretAccessor"
  member    = local.api_principal

  # The principal's pool (PROJECT.svc.id.goog) exists only once the cluster does.
  depends_on = [google_container_cluster.pilot]
}

resource "google_secret_manager_secret_iam_member" "migrate" {
  for_each = {
    DATABASE_URL = google_secret_manager_secret.env["DATABASE_URL"].secret_id
    SQL_CA       = google_secret_manager_secret.sql_ca.secret_id
  }

  project   = var.project_id
  secret_id = each.value
  role      = "roles/secretmanager.secretAccessor"
  member    = local.migrate_principal

  depends_on = [google_container_cluster.pilot]
}
