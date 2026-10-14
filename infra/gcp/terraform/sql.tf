# Cloud SQL PostgreSQL: Enterprise edition, one shared-core instance in one
# zone, private address only, fixed disk, seven daily backups kept in the
# region. Nothing here grows on its own. Shared-core tiers carry no Cloud SQL
# SLA; the pilot accepts that, as its plan says.

resource "google_sql_database_instance" "pg" {
  name             = "${var.name}-pg"
  region           = var.region
  database_version = var.database_version

  deletion_protection = true

  settings {
    tier              = "db-g1-small"
    edition           = "ENTERPRISE"
    availability_type = "ZONAL"
    activation_policy = "ALWAYS"

    disk_type       = "PD_SSD"
    disk_size       = var.database_disk_gb
    disk_autoresize = false

    deletion_protection_enabled = true

    location_preference {
      zone = var.zone
    }

    ip_configuration {
      ipv4_enabled                                  = false
      private_network                               = google_compute_network.vpc.id
      allocated_ip_range                            = google_compute_global_address.private_services.name
      enable_private_path_for_google_cloud_services = false
      ssl_mode                                      = "ENCRYPTED_ONLY"
      server_ca_mode                                = "GOOGLE_MANAGED_INTERNAL_CA"
    }

    backup_configuration {
      enabled                        = true
      start_time                     = "08:00"
      location                       = var.region
      point_in_time_recovery_enabled = false

      backup_retention_settings {
        retained_backups = 7
        retention_unit   = "COUNT"
      }
    }

    maintenance_window {
      day          = 7
      hour         = 9
      update_track = "stable"
    }

    # Query Insights would keep query text and client addresses.
    insights_config {
      query_insights_enabled = false
    }

    # A backend waiting on an advisory lock notices a client that died within
    # ten seconds, so a sign-in start whose process died cannot hold an
    # owner's computer key for a whole bot operation.
    database_flags {
      name  = "client_connection_check_interval"
      value = "10000"
    }

    user_labels = local.labels
  }

  depends_on = [
    google_project_service.enabled["sqladmin.googleapis.com"],
    google_service_networking_connection.private_services,
  ]
}

resource "google_sql_database" "hush" {
  name     = "hush"
  instance = google_sql_database_instance.pg.name
}

# URI-safe by construction (no special characters), so it can sit in a URL.
resource "random_password" "db" {
  length  = 32
  special = false
}

resource "google_sql_user" "app" {
  name     = "hush"
  instance = google_sql_database_instance.pg.name
  password = random_password.db.result

  # Postgres refuses to drop a role that owns objects; leave it to the operator.
  deletion_policy = "ABANDON"
}

locals {
  sql_ca_file = "${local.secrets_mount}/sql-server-ca.pem"

  # pg verifies the server against the instance CA (verify-ca: the address is
  # an IP, so there is no hostname to check); Prisma's CLI, which only
  # understands sslmode=require-style values, still connects encrypted.
  database_url = "postgresql://${google_sql_user.app.name}:${random_password.db.result}@${google_sql_database_instance.pg.private_ip_address}:5432/${google_sql_database.hush.name}?uselibpqcompat=true&sslmode=verify-ca&sslrootcert=${local.sql_ca_file}"
}
