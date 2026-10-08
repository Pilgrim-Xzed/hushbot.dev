terraform {
  required_version = ">= 1.9"

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 8.6"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.6"
    }
  }

  # State lives in the bucket that scripts/bootstrap.sh creates. Pass it at init:
  #   terraform init -backend-config=backend.hcl
  backend "gcs" {}
}
