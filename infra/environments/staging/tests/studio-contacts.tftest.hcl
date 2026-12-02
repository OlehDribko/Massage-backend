# Studio details of client emails (STUDIO_*): each variable that is set adds
# its environment entry to the API task; none set adds nothing.
# Offline: the AWS provider is mocked (no credentials, no state, plan only).
#   terraform init -backend=false && terraform test

mock_provider "aws" {
  mock_data "aws_iam_policy_document" {
    defaults = { json = "{\"Version\":\"2012-10-17\",\"Statement\":[]}" }
  }
  mock_resource "aws_subnet" {
    override_during = plan
    defaults        = { availability_zone_id = "euw3-az1", id = "subnet-00000000000000000" }
  }
}

variables {
  aws_account_id           = "000000000000"
  github_oidc_provider_arn = "arn:aws:iam::000000000000:oidc-provider/token.actions.githubusercontent.com"
  booking_api_image        = "000000000000.dkr.ecr.eu-west-3.amazonaws.com/massage/booking-api@sha256:0000000000000000000000000000000000000000000000000000000000000000"
  booking_migrate_image    = "000000000000.dkr.ecr.eu-west-3.amazonaws.com/massage/booking-migrate@sha256:0000000000000000000000000000000000000000000000000000000000000000"
  booking_image_commit_sha = "0000000000000000000000000000000000000000"
}

run "none_set" {
  command = plan

  assert {
    condition     = length([for e in jsondecode(aws_ecs_task_definition.api.container_definitions)[0].environment : e if startswith(e.name, "STUDIO_")]) == 0
    error_message = "no studio variable set: no STUDIO_* entry"
  }
}

run "all_set" {
  command = plan

  variables {
    studio_phone   = "+33 6 00 00 00 00"
    studio_email   = "contact@example.invalid"
    studio_address = "1 rue de l'Exemple, 33000 Bordeaux"
    studio_hours   = "Mar – Dim, 10h – 19h"
  }

  assert {
    condition = {
      for e in jsondecode(aws_ecs_task_definition.api.container_definitions)[0].environment : e.name => e.value if startswith(e.name, "STUDIO_")
      } == {
      STUDIO_PHONE   = "+33 6 00 00 00 00"
      STUDIO_EMAIL   = "contact@example.invalid"
      STUDIO_ADDRESS = "1 rue de l'Exemple, 33000 Bordeaux"
      STUDIO_HOURS   = "Mar – Dim, 10h – 19h"
    }
    error_message = "all four STUDIO_* entries with their values"
  }
}

run "partly_set" {
  command = plan

  variables {
    studio_email = "contact@example.invalid"
  }

  assert {
    condition     = [for e in jsondecode(aws_ecs_task_definition.api.container_definitions)[0].environment : e.name if startswith(e.name, "STUDIO_")] == ["STUDIO_EMAIL"]
    error_message = "only the variable that is set"
  }
}

run "refuses_a_bad_email" {
  command = plan

  variables {
    studio_email = "not-an-email"
  }

  expect_failures = [var.studio_email]
}
