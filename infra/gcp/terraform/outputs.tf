output "ingress_ip" {
  description = "The load balancer's address; site_hostname and app_hostname must resolve to it."
  value       = google_compute_global_address.ingress.address
}

output "nat_ip" {
  description = "Every outbound connection (E2B, model providers) comes from this address."
  value       = google_compute_address.nat.address
}

output "dns_records" {
  description = "Records to publish when Cloud DNS is not managing the domain."
  value = {
    site = {
      name = var.site_hostname
      type = "A"
      data = google_compute_global_address.ingress.address
    }
    app = {
      name = var.app_hostname
      type = "A"
      data = google_compute_global_address.ingress.address
    }
    site_certificate_authorization = {
      name = trimsuffix(local.dns_authorization_records.site.name, ".")
      type = local.dns_authorization_records.site.type
      data = local.dns_authorization_records.site.data
    }
    app_certificate_authorization = {
      name = trimsuffix(local.dns_authorization_records.app.name, ".")
      type = local.dns_authorization_records.app.type
      data = local.dns_authorization_records.app.data
    }
  }
}

output "name_servers" {
  description = "Delegate the domain here when Cloud DNS manages it."
  value       = local.manage_dns ? google_dns_managed_zone.app[0].name_servers : []
}

output "sql_private_ip" {
  value = google_sql_database_instance.pg.private_ip_address
}

output "operator_secrets" {
  description = "Secrets that need a version from the operator before the API can start."
  value       = { for name, help in local.operator_secrets : name => help }
}

# Everything scripts/build-push.sh, deploy.sh and secrets.sh read, as one
# document. CI gets a copy as the HUSH_DEPLOY_CONFIG repository variable
# (scripts/ci-config.sh), so it never needs Terraform state, which holds the
# database password. Identifiers only; nothing here is secret.
output "deploy_config" {
  description = "Inputs for the release scripts; publish to CI with scripts/ci-config.sh."
  value = {
    project_id       = var.project_id
    region           = var.region
    cluster_name     = google_container_cluster.pilot.name
    cluster_location = google_container_cluster.pilot.location
    get_credentials  = "gcloud container clusters get-credentials ${google_container_cluster.pilot.name} --location ${google_container_cluster.pilot.location} --project ${var.project_id} --dns-endpoint"
    image_repository = local.image_repository
    secret_ids       = { for name, secret in google_secret_manager_secret.env : name => secret.secret_id }

    # Values deploy.sh substitutes for __NAME__ tokens in ../k8s.
    render_values = {
      PROJECT_ID     = var.project_id
      REGION         = var.region
      ZONE           = var.zone
      SITE_HOSTNAME  = var.site_hostname
      APP_HOSTNAME   = var.app_hostname
      STATIC_IP_NAME = google_compute_global_address.ingress.name
      CERTMAP        = google_certificate_manager_certificate_map.app.name
      IMAGE_REPO     = local.image_repository
      SQL_CIDR       = local.private_services_cidr
      NODES_CIDR     = google_compute_subnetwork.nodes.ip_cidr_range
      EDGE_POLICY    = var.cloudflare_only ? google_compute_security_policy.edge[0].name : ""
      NAMESPACE      = local.k8s_namespace
    }

    secret_provider_classes_yaml = templatefile("${path.module}/templates/secret-provider-classes.yaml.tftpl", {
      namespace        = local.k8s_namespace
      project_id       = var.project_id
      env_secrets      = { for name, secret in google_secret_manager_secret.env : name => secret.secret_id }
      sql_ca_secret_id = google_secret_manager_secret.sql_ca.secret_id
    })

    # Inputs for google-github-actions/auth; empty without github_repository_id.
    workload_identity_provider = local.ci_enabled ? google_iam_workload_identity_pool_provider.github[0].name : ""
    deploy_service_account     = local.ci_enabled ? google_service_account.deploy[0].email : ""
  }
}
