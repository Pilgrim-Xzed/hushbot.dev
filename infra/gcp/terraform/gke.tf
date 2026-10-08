# One regional Autopilot cluster. Autopilot bills the Pods' requests only,
# so the API's fixed request is the compute bill; the cluster fee is covered
# by the billing account's GKE free-tier credit for one cluster.

resource "google_service_account" "node" {
  account_id   = "${var.name}-node"
  display_name = "Hush GKE node"
}

resource "google_project_iam_member" "node_default" {
  project = var.project_id
  role    = "roles/container.defaultNodeServiceAccount"
  member  = "serviceAccount:${google_service_account.node.email}"
}

resource "google_artifact_registry_repository_iam_member" "node_pull" {
  project    = var.project_id
  location   = google_artifact_registry_repository.images.location
  repository = google_artifact_registry_repository.images.name
  role       = "roles/artifactregistry.reader"
  member     = "serviceAccount:${google_service_account.node.email}"
}

resource "google_container_cluster" "pilot" {
  name     = var.name
  location = var.region

  enable_autopilot    = true
  deletion_protection = true

  network         = google_compute_network.vpc.id
  subnetwork      = google_compute_subnetwork.nodes.id
  networking_mode = "VPC_NATIVE"

  ip_allocation_policy {
    cluster_secondary_range_name  = "pods"
    services_secondary_range_name = "services"
  }

  release_channel {
    channel = "REGULAR"
  }

  # Nodes without public addresses; egress goes through the NAT.
  private_cluster_config {
    enable_private_nodes    = true
    enable_private_endpoint = false
  }

  # The public IP endpoint stays closed unless CIDRs are listed; kubectl uses
  # the DNS endpoint, which authenticates with IAM and needs no allow list.
  master_authorized_networks_config {
    gcp_public_cidrs_access_enabled = false

    dynamic "cidr_blocks" {
      for_each = var.kubectl_authorized_cidrs
      content {
        cidr_block   = cidr_blocks.value
        display_name = "operator"
      }
    }
  }

  control_plane_endpoints_config {
    dns_endpoint_config {
      allow_external_traffic = true
    }
  }

  workload_identity_config {
    workload_pool = "${var.project_id}.svc.id.goog"
  }

  # Secrets are mounted straight from Secret Manager; no Kubernetes Secrets.
  secret_manager_config {
    enabled = true
  }

  # The HTTPS load balancer is declared as a Gateway (../k8s/20-gateway.yaml).
  gateway_api_config {
    channel = "CHANNEL_STANDARD"
  }

  # Autopilot nodes run as this least-privilege account.
  cluster_autoscaling {
    auto_provisioning_defaults {
      service_account = google_service_account.node.email
      oauth_scopes    = ["https://www.googleapis.com/auth/cloud-platform"]
    }
  }

  node_pool_auto_config {
    node_kubelet_config {
      insecure_kubelet_readonly_port_enabled = "FALSE"
    }
  }

  logging_config {
    enable_components = ["SYSTEM_COMPONENTS", "WORKLOADS"]
  }

  monitoring_config {
    enable_components = ["SYSTEM_COMPONENTS"]
    managed_prometheus {
      enabled = true
    }
  }

  # Namespace-level cost allocation in billing exports, at no charge.
  cost_management_config {
    enabled = true
  }

  # Control-plane and node upgrades land on weekend mornings (UTC).
  maintenance_policy {
    recurring_window {
      start_time = "2026-01-03T06:00:00Z"
      end_time   = "2026-01-03T12:00:00Z"
      recurrence = "FREQ=WEEKLY;BYDAY=SA,SU"
    }
  }

  resource_labels = local.labels

  depends_on = [
    google_project_service.enabled["container.googleapis.com"],
    google_project_service.enabled["secretmanager.googleapis.com"],
    google_project_iam_member.node_default,
    google_artifact_registry_repository_iam_member.node_pull,
  ]
}
