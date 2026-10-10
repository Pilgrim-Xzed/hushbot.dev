# The desktop app's release store: the signed DMG, the update zip with its
# blockmap, the checksum and the channel file, copied here by the release
# workflow (.github/workflows/desktop-mac.yml, scripts/release-store.sh)
# once a release is public. Everyone may read it and only the deploy
# service account writes it. The API's stable download address redirects to
# the versioned file here and its update feed reads from here, so nothing is
# relayed through the cluster any more: Google serves public objects from its
# own edge, which is what makes a 230 MB download quick far from the region.
# Nothing here is user data.

resource "google_storage_bucket" "releases" {
  name          = "${var.project_id}-releases"
  location      = var.releases_location
  storage_class = "STANDARD"
  labels        = local.labels

  uniform_bucket_level_access = true
  public_access_prevention    = "inherited"

  depends_on = [google_project_service.enabled["storage.googleapis.com"]]
}

# The organization restricts sharing to its own domain (the
# iam.allowedPolicyMemberDomains constraint), which forbids a grant to
# allUsers anywhere under it. This project alone is exempted, so the one
# public thing it holds, the release store, can be read by everyone. Setting
# it needs Organization Policy Administrator on the organization, which the
# operator who applies this has; CI never touches it.
resource "google_org_policy_policy" "public_sharing" {
  name   = "projects/${var.project_id}/policies/iam.allowedPolicyMemberDomains"
  parent = "projects/${var.project_id}"

  spec {
    inherit_from_parent = false
    rules {
      allow_all = "TRUE"
    }
  }

  depends_on = [google_project_service.enabled["orgpolicy.googleapis.com"]]
}

# A release is public by definition.
resource "google_storage_bucket_iam_member" "releases_public" {
  bucket = google_storage_bucket.releases.name
  role   = "roles/storage.objectViewer"
  member = "allUsers"

  depends_on = [google_org_policy_policy.public_sharing]
}

# The release workflow writes and replaces objects; the bucket itself stays Terraform's.
resource "google_storage_bucket_iam_member" "releases_ci" {
  count = local.ci_enabled ? 1 : 0

  bucket = google_storage_bucket.releases.name
  role   = "roles/storage.objectAdmin"
  member = "serviceAccount:${google_service_account.deploy[0].email}"
}

locals {
  # Where the files are read: the bucket's public address, under the desktop prefix.
  releases_url = "https://storage.googleapis.com/${google_storage_bucket.releases.name}/desktop/"
}
