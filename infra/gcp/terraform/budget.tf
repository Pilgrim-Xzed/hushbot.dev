# Budget alerts: actual and forecast at each mark in var.budget_alert_usd,
# and actual at the budget itself. Alerts inform; nothing here can stop
# spend, which is why the resources above are fixed in size.

resource "google_monitoring_notification_channel" "budget" {
  for_each = toset(var.budget_alert_emails)

  display_name = "Hush pilot budget (${each.value})"
  type         = "email"

  labels = {
    email_address = each.value
  }

  depends_on = [google_project_service.enabled["monitoring.googleapis.com"]]
}

locals {
  create_budget = var.billing_account_id != ""

  budget_marks = [
    for usd in var.budget_alert_usd : usd / var.budget_amount_usd
    if usd > 0 && usd < var.budget_amount_usd
  ]
}

resource "google_billing_budget" "pilot" {
  count = local.create_budget ? 1 : 0

  billing_account = var.billing_account_id
  display_name    = "${var.name} monthly cap"

  budget_filter {
    projects               = ["projects/${data.google_project.this.number}"]
    credit_types_treatment = "INCLUDE_ALL_CREDITS"
    calendar_period        = "MONTH"
  }

  amount {
    specified_amount {
      currency_code = "USD"
      units         = tostring(floor(var.budget_amount_usd))
    }
  }

  # In the order the API keeps them (actual spend, then forecast), so plans
  # stay quiet.
  dynamic "threshold_rules" {
    for_each = local.budget_marks
    content {
      threshold_percent = threshold_rules.value
      spend_basis       = "CURRENT_SPEND"
    }
  }

  threshold_rules {
    threshold_percent = 1.0
    spend_basis       = "CURRENT_SPEND"
  }

  dynamic "threshold_rules" {
    for_each = local.budget_marks
    content {
      threshold_percent = threshold_rules.value
      spend_basis       = "FORECASTED_SPEND"
    }
  }

  # Without addresses, alerts go to the billing account's admins and users
  # (the default, which the API stores as no rule at all).
  dynamic "all_updates_rule" {
    for_each = length(var.budget_alert_emails) > 0 ? [1] : []
    content {
      monitoring_notification_channels = [
        for channel in google_monitoring_notification_channel.budget : channel.id
      ]
      disable_default_iam_recipients = true
    }
  }

  depends_on = [google_project_service.enabled["billingbudgets.googleapis.com"]]
}
