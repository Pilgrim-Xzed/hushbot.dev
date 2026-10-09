# Browser egress: every bot computer's Chromium reaches the web from one
# static address this project owns, never from the sandbox provider's shared,
# rotating ones. The proxy (apps/egress) runs as one container on a small
# Container-Optimized OS VM in var.egress_region, where the address was
# reserved; the sandboxes reach it over TLS pinned to its certificate.
#
# Its secrets get their versions from scripts/egress-provision.sh, never from
# this configuration, so neither the key nor the HMAC secret enters state. The
# VM exists only once var.egress_image names a pushed image.

# The address was reserved by hand before this file existed; adopt it rather
# than reserve another. In a project without it, reserve it first (README,
# "Egress").
import {
  to = google_compute_address.egress
  id = "projects/${var.project_id}/regions/${var.egress_region}/addresses/hush-egress-1"
}

resource "google_compute_address" "egress" {
  name         = "hush-egress-1"
  region       = var.egress_region
  address_type = "EXTERNAL"
  network_tier = "PREMIUM"

  # Exactly as reserved: a different description would replace the address.
  description = "hush bot browsing egress; used only by the egress proxy"

  # Sites learn this address; a released one never comes back.
  lifecycle {
    prevent_destroy = true
  }

  depends_on = [google_project_service.enabled["compute.googleapis.com"]]
}

resource "google_compute_subnetwork" "egress" {
  name          = "${var.name}-egress"
  region        = var.egress_region
  network       = google_compute_network.vpc.id
  ip_cidr_range = "10.11.0.0/28"

  private_ip_google_access = true

  # No flow logs: they would record every destination.
}

# Sandboxes connect from anywhere their provider runs; the proxy itself
# authenticates them. No SSH rule: the VM is replaced, never logged into.
resource "google_compute_firewall" "egress_https" {
  name          = "${var.name}-egress-https"
  network       = google_compute_network.vpc.id
  direction     = "INGRESS"
  source_ranges = ["0.0.0.0/0"]
  target_tags   = ["hush-egress"]

  allow {
    protocol = "tcp"
    ports    = ["443"]
  }
}

# The proxy already refuses private destinations; this keeps a mistake there
# from reaching the cluster or the database.
resource "google_compute_firewall" "egress_private" {
  name               = "${var.name}-egress-private"
  network            = google_compute_network.vpc.id
  direction          = "EGRESS"
  priority           = 900
  destination_ranges = ["10.0.0.0/8", "100.64.0.0/10", "172.16.0.0/12", "192.168.0.0/16"]
  target_tags        = ["hush-egress"]

  deny {
    protocol = "all"
  }
}

# The proxy's TLS identity, files under its secrets mount. The HMAC secret is
# HUSH_EGRESS_SECRET in secrets.tf, which the API shares.
resource "google_secret_manager_secret" "egress_tls" {
  for_each = toset(["key", "cert"])

  secret_id = "${var.name}-egress-tls-${each.key}"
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

resource "google_service_account" "egress" {
  account_id   = "${var.name}-egress"
  display_name = "Hush egress proxy"
}

resource "google_secret_manager_secret_iam_member" "egress" {
  for_each = {
    HUSH_EGRESS_SECRET = google_secret_manager_secret.env["HUSH_EGRESS_SECRET"].secret_id
    tls_key            = google_secret_manager_secret.egress_tls["key"].secret_id
    tls_cert           = google_secret_manager_secret.egress_tls["cert"].secret_id
  }

  project   = var.project_id
  secret_id = each.value
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.egress.email}"
}

resource "google_artifact_registry_repository_iam_member" "egress_pull" {
  project    = var.project_id
  location   = google_artifact_registry_repository.images.location
  repository = google_artifact_registry_repository.images.name
  role       = "roles/artifactregistry.reader"
  member     = "serviceAccount:${google_service_account.egress.email}"
}

locals {
  egress_vm          = var.egress_image != ""
  egress_env_secrets = ["HUSH_EGRESS_ADDRESS", "HUSH_EGRESS_FINGERPRINT", "HUSH_EGRESS_SECRET"]

  egress_user_data = templatefile("${path.module}/templates/egress-cloud-init.yaml.tftpl", {
    image              = var.egress_image
    registry           = split("/", local.image_repository)[0]
    project_id         = var.project_id
    public_ip          = google_compute_address.egress.address
    secret_id          = google_secret_manager_secret.env["HUSH_EGRESS_SECRET"].secret_id
    tls_key_secret_id  = google_secret_manager_secret.egress_tls["key"].secret_id
    tls_cert_secret_id = google_secret_manager_secret.egress_tls["cert"].secret_id
  })
}

# Container-Optimized OS reads its cloud-init only at boot, so a new image or
# boot configuration means a new VM rather than a metadata edit.
resource "terraform_data" "egress_vm" {
  input = {
    image     = var.egress_image
    user_data = sha256(local.egress_user_data)
  }
}

resource "google_compute_instance" "egress" {
  count = local.egress_vm ? 1 : 0

  name         = "${var.name}-egress"
  zone         = var.egress_zone
  machine_type = var.egress_machine_type
  tags         = ["hush-egress"]

  allow_stopping_for_update = true

  boot_disk {
    initialize_params {
      image = "cos-cloud/cos-stable"
      size  = 10
      type  = "pd-balanced"
    }
  }

  network_interface {
    subnetwork = google_compute_subnetwork.egress.id

    access_config {
      nat_ip       = google_compute_address.egress.address
      network_tier = "PREMIUM"
    }
  }

  service_account {
    email  = google_service_account.egress.email
    scopes = ["cloud-platform"]
  }

  shielded_instance_config {
    enable_secure_boot          = true
    enable_vtpm                 = true
    enable_integrity_monitoring = true
  }

  # No logging agent: the proxy logs one line at startup and nothing else, and
  # nobody logs in (OS Login, no project keys, no SSH rule).
  metadata = {
    user-data              = local.egress_user_data
    google-logging-enabled = "false"
    enable-oslogin         = "TRUE"
    block-project-ssh-keys = "TRUE"
  }

  lifecycle {
    replace_triggered_by = [terraform_data.egress_vm]

    precondition {
      condition     = startswith(var.egress_image, "${local.image_repository}/")
      error_message = "egress_image must come from this project's image repository (scripts/build-push.sh egress prints it)."
    }
  }

  depends_on = [
    google_secret_manager_secret_iam_member.egress,
    google_artifact_registry_repository_iam_member.egress_pull,
  ]
}
