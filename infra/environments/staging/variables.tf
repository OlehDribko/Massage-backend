variable "aws_account_id" {
  description = "ID of the only AWS account this configuration may manage (checked via allowed_account_ids)."
  type        = string

  validation {
    condition     = can(regex("^[0-9]{12}$", var.aws_account_id))
    error_message = "aws_account_id must be a 12-digit AWS account ID."
  }
}

variable "region" {
  description = "AWS region of the staging environment."
  type        = string
  default     = "eu-west-3"

  validation {
    condition     = can(regex("^[a-z]{2}(-[a-z]+)+-[0-9]$", var.region))
    error_message = "region must look like an AWS region name, e.g. eu-west-3."
  }
}

variable "name_prefix" {
  description = "Prefix for resource names in this environment."
  type        = string
  default     = "massage-staging"

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{1,30}[a-z0-9]$", var.name_prefix))
    error_message = "name_prefix must be 3-32 characters: lowercase letters, digits and hyphens."
  }
}

variable "vpc_cidr" {
  description = "IPv4 CIDR of the staging VPC (/16 to /24)."
  type        = string
  default     = "10.20.0.0/16"

  validation {
    condition     = can(cidrhost(var.vpc_cidr, 0)) && tonumber(split("/", var.vpc_cidr)[1]) >= 16 && tonumber(split("/", var.vpc_cidr)[1]) <= 24
    error_message = "vpc_cidr must be a valid IPv4 CIDR between /16 and /24."
  }
}

variable "availability_zones" {
  description = "Exactly two distinct availability zones in the region (one public subnet each)."
  type        = list(string)
  default     = ["eu-west-3a", "eu-west-3b"]

  validation {
    condition     = length(var.availability_zones) == 2 && length(distinct(var.availability_zones)) == 2
    error_message = "availability_zones must contain exactly two distinct zones."
  }
}

variable "app_port" {
  description = "Container port of the booking API (PORT in the runtime image, EXPOSE 3001)."
  type        = number
  default     = 3001

  validation {
    condition     = var.app_port >= 1024 && var.app_port <= 65535 && floor(var.app_port) == var.app_port
    error_message = "app_port must be an integer between 1024 and 65535."
  }
}

variable "alb_ingress_cidrs" {
  description = "IPv4 CIDRs allowed to reach the future ALB on HTTP/HTTPS."
  type        = list(string)
  default     = ["0.0.0.0/0"]

  validation {
    condition     = length(var.alb_ingress_cidrs) > 0 && alltrue([for cidr in var.alb_ingress_cidrs : can(cidrhost(cidr, 0))])
    error_message = "alb_ingress_cidrs must be a non-empty list of valid IPv4 CIDRs."
  }
}

variable "ecr_namespace" {
  description = "Namespace of the ECR repositories (<namespace>/booking-api, <namespace>/booking-migrate). Shared by staging and production, so it is independent of name_prefix."
  type        = string
  default     = "massage"

  validation {
    condition     = can(regex("^[a-z0-9]+(?:[._-][a-z0-9]+)*$", var.ecr_namespace))
    error_message = "ecr_namespace must be lowercase letters and digits, optionally separated by '.', '_' or '-'."
  }
}

variable "ecr_untagged_expiry_days" {
  description = "Untagged images older than this many days are expired. Tagged images are never expired automatically."
  type        = number
  default     = 30

  validation {
    condition     = var.ecr_untagged_expiry_days >= 7 && floor(var.ecr_untagged_expiry_days) == var.ecr_untagged_expiry_days
    error_message = "ecr_untagged_expiry_days must be an integer of at least 7."
  }
}

variable "github_oidc_provider_arn" {
  description = "ARN of the existing GitHub Actions OIDC provider (created in infra/bootstrap; `terraform output -raw github_oidc_provider_arn` there)."
  type        = string

  validation {
    condition     = var.github_oidc_provider_arn == "arn:aws:iam::${var.aws_account_id}:oidc-provider/token.actions.githubusercontent.com"
    error_message = "github_oidc_provider_arn must be the GitHub OIDC provider in account aws_account_id."
  }
}

# GitHub repository allowed to publish images. Owner and repository IDs are
# public and part of the immutable `sub` claim (same values as in
# infra/bootstrap).
variable "github_owner" {
  description = "GitHub repository owner (login)."
  type        = string
  default     = "OlehDribko"
}

variable "github_owner_id" {
  description = "Numeric GitHub ID of the repository owner."
  type        = string
  default     = "131261254"

  validation {
    condition     = can(regex("^[0-9]+$", var.github_owner_id))
    error_message = "github_owner_id must be numeric."
  }
}

variable "github_repository" {
  description = "GitHub repository name."
  type        = string
  default     = "Massage-backend"
}

variable "github_repository_id" {
  description = "Numeric GitHub ID of the repository."
  type        = string
  default     = "1318544830"

  validation {
    condition     = can(regex("^[0-9]+$", var.github_repository_id))
    error_message = "github_repository_id must be numeric."
  }
}

# --- Booking deployment (ECS Fargate, API Gateway) ---

variable "booking_api_image" {
  description = "Initial booking API image, by digest (<registry>/<ecr_namespace>/booking-api@sha256:...). Later deployments register new task definition revisions from the deploy workflow; Terraform does not roll them back."
  type        = string

  validation {
    condition     = can(regex("^${var.aws_account_id}\\.dkr\\.ecr\\.${var.region}\\.amazonaws\\.com/${var.ecr_namespace}/booking-api@sha256:[0-9a-f]{64}$", var.booking_api_image))
    error_message = "booking_api_image must be <account>.dkr.ecr.<region>.amazonaws.com/<ecr_namespace>/booking-api@sha256:<64 hex>."
  }
}

variable "booking_migrate_image" {
  description = "Initial booking migration image, by digest (<registry>/<ecr_namespace>/booking-migrate@sha256:...)."
  type        = string

  validation {
    condition     = can(regex("^${var.aws_account_id}\\.dkr\\.ecr\\.${var.region}\\.amazonaws\\.com/${var.ecr_namespace}/booking-migrate@sha256:[0-9a-f]{64}$", var.booking_migrate_image))
    error_message = "booking_migrate_image must be <account>.dkr.ecr.<region>.amazonaws.com/<ecr_namespace>/booking-migrate@sha256:<64 hex>."
  }
}

variable "booking_image_commit_sha" {
  description = "Commit SHA of the initial images (APP_VERSION of the initial API task definition)."
  type        = string

  validation {
    condition     = can(regex("^[0-9a-f]{40}$", var.booking_image_commit_sha))
    error_message = "booking_image_commit_sha must be a full 40-character commit SHA."
  }
}

variable "booking_runtime_db_role" {
  description = "PostgreSQL runtime role that the migration task grants DML to (BOOKING_RUNTIME_ROLE). Must already exist in the staging database."
  type        = string
  default     = "booking_app"

  validation {
    condition     = can(regex("^[a-z_][a-z0-9_]{0,62}$", var.booking_runtime_db_role))
    error_message = "booking_runtime_db_role must be a lowercase PostgreSQL role name."
  }
}

variable "api_cpu" {
  description = "Fargate CPU units of the API task (256 = 0.25 vCPU)."
  type        = number
  default     = 256

  validation {
    condition     = contains([256, 512, 1024], var.api_cpu)
    error_message = "api_cpu must be 256, 512 or 1024."
  }
}

variable "api_memory" {
  description = "Memory (MiB) of the API task; must be a valid Fargate combination with api_cpu."
  type        = number
  default     = 512

  validation {
    condition     = contains([512, 1024, 2048], var.api_memory)
    error_message = "api_memory must be 512, 1024 or 2048."
  }
}

variable "log_retention_days" {
  description = "CloudWatch Logs retention for the API, migration and API Gateway access logs."
  type        = number
  default     = 14

  validation {
    condition     = contains([1, 3, 5, 7, 14, 30], var.log_retention_days)
    error_message = "log_retention_days must be one of 1, 3, 5, 7, 14, 30."
  }
}

variable "vpc_link_az_ids" {
  description = "AZ IDs where API Gateway VPC links V2 are supported in the region (eu-west-3: euw3-az1, euw3-az3). The VPC link uses only the public subnets in these AZs."
  type        = list(string)
  default     = ["euw3-az1", "euw3-az3"]
}

variable "api_throttling_rate_limit" {
  description = "Steady-state request rate limit (requests/second) of the HTTP API $default route. Best effort, not a cost limit; the cost estimate in infra/staging-deploy.md assumes 2 rps all day (172,800 requests/day) as a scenario."
  type        = number
  default     = 2
}

variable "api_throttling_burst_limit" {
  description = "Burst limit of the HTTP API $default route."
  type        = number
  default     = 10
}

variable "github_deploy_environment" {
  description = "GitHub environment of the staging deploy job; part of the deploy role's trusted `sub` claim."
  type        = string
  default     = "staging"

  validation {
    condition     = can(regex("^[A-Za-z0-9_-]{1,64}$", var.github_deploy_environment))
    error_message = "github_deploy_environment must be 1-64 characters [A-Za-z0-9_-]."
  }
}

variable "firebase_project_id" {
  description = "Firebase project of this environment (staging only; production uses its own project). Its ID tokens are accepted by the API; the service account key in SSM must belong to it."
  type        = string
  default     = "massage-fr"

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{4,28}[a-z0-9]$", var.firebase_project_id)) && !startswith(var.firebase_project_id, "demo-")
    error_message = "firebase_project_id must be a real Firebase project ID (6-30 lowercase letters, digits, hyphens; not a demo- emulator project)."
  }
}

variable "frontend_url" {
  description = "FRONTEND_URL of the API while marketing is off (with marketing on, marketing_frontend_url is used). The CORS origin only while cors_allowed_origins and cors_allowed_origin_patterns are both empty. Exact origin: scheme, host and optional port; no path, no trailing slash, no wildcard."
  type        = string
  default     = "http://localhost:3000"

  validation {
    condition     = can(regex("^https?://[a-z0-9.-]+(:[0-9]{1,5})?$", var.frontend_url))
    error_message = "frontend_url must be an exact origin such as https://app.example.com or http://localhost:3000 (no path, no trailing slash, no wildcard)."
  }
}

variable "cors_allowed_origins" {
  description = "CORS_ALLOWED_ORIGINS of the API: exact browser origins allowed by CORS (scheme, lowercase host, optional port; no path, no trailing slash, no wildcard). Independent of frontend_url, which stays the base of email links."
  type        = list(string)
  default     = ["https://massage-e9zb.vercel.app", "http://localhost:3000"]

  validation {
    condition     = length(var.cors_allowed_origins) <= 20 && alltrue([for origin in var.cors_allowed_origins : can(regex("^https?://[a-z0-9.-]+(:[0-9]{1,5})?$", origin))])
    error_message = "cors_allowed_origins: at most 20 exact origins such as https://app.example.com or http://localhost:3000 (no path, no trailing slash, no wildcard)."
  }
}

variable "cors_allowed_origin_patterns" {
  description = "CORS_ALLOWED_ORIGIN_PATTERNS of the API: anchored regular expressions for preview deployments of this frontend project only (never every *.vercel.app). Each starts with ^https://, ends with $, escapes every dot as \\. and has no | or ,."
  type        = list(string)
  # Preview deployments of the Vercel project massage-e9zb (team olehdrs-projects).
  default = ["^https://massage-e9zb-[a-z0-9]+-olehdrs-projects\\.vercel\\.app$"]

  validation {
    condition = length(var.cors_allowed_origin_patterns) <= 10 && alltrue([
      for pattern in var.cors_allowed_origin_patterns :
      length(pattern) <= 200 && startswith(pattern, "^https://") && endswith(pattern, "$") && !can(regex("[|,]", pattern)) && !can(regex("(^|[^\\\\])\\.", pattern))
    ])
    error_message = "cors_allowed_origin_patterns: at most 10 patterns, each starting with ^https://, ending with $, every dot escaped as \\., without | or , (at most 200 characters)."
  }
}

# --- Booking notifications (module inside the API process, docs/notifications.md) ---
# Off by default. While off, the API task gets no notification settings and no
# BREVO_API_KEY secret, so a missing SSM parameter cannot block the API start.

variable "enable_booking_notifications" {
  description = "ENABLE_BOOKING_NOTIFICATIONS of the API. true also wires the BREVO_API_KEY secret (SSM parameter must exist) and requires the settings below."
  type        = bool
  default     = false
}

variable "notification_studio_email" {
  description = "Studio mailbox for booking notifications (NOTIFICATION_STUDIO_EMAIL). Must also be in notification_recipient_allowlist. Required when notifications are on."
  type        = string
  default     = null

  validation {
    condition     = var.notification_studio_email == null || can(regex("^[^@\\s,]+@[^@\\s,]+\\.[^@\\s,]+$", var.notification_studio_email))
    error_message = "notification_studio_email must be an email address."
  }
}

variable "allow_any_recipient" {
  description = "true: staging emails any address (NOTIFICATIONS_ALLOW_ANY_RECIPIENT=true), with neither NOTIFICATION_RECIPIENT_ALLOWLIST nor MARKETING_RECIPIENT_ALLOWLIST; notification_recipient_allowlist is then not used. Owner's decision 2026-12-02: the staging site is used as the working one. Needs an API image that knows the flag."
  type        = bool
  default     = false
}

variable "notification_recipient_allowlist" {
  description = "The only recipients staging may email: approved test mailboxes, used as NOTIFICATION_RECIPIENT_ALLOWLIST and MARKETING_RECIPIENT_ALLOWLIST. Kept out of Git (terraform.tfvars). Required when notifications or marketing are on, unless allow_any_recipient."
  type        = list(string)
  default     = []

  validation {
    condition     = alltrue([for email in var.notification_recipient_allowlist : can(regex("^[^@\\s,]+@[^@\\s,]+\\.[^@\\s,]+$", email))])
    error_message = "notification_recipient_allowlist must contain email addresses only."
  }
}

variable "email_from_name" {
  description = "Sender name of booking and marketing emails (EMAIL_FROM_NAME), also the signature of client emails. Used while notifications or marketing are on."
  type        = string
  default     = "Стефанія Бень"

  validation {
    condition     = length(trimspace(var.email_from_name)) > 0 && length(var.email_from_name) <= 70 && !can(regex("[\\r\\n,]", var.email_from_name))
    error_message = "email_from_name must be a non-empty single line (at most 70 characters, no comma)."
  }
}

variable "email_from_email" {
  description = "Sender address (EMAIL_FROM_EMAIL) of booking and marketing emails; must be a verified sender or on an authenticated domain in Brevo. Required when notifications or marketing are on."
  type        = string
  default     = null

  validation {
    condition     = var.email_from_email == null || can(regex("^[^@\\s,]+@[^@\\s,]+\\.[^@\\s,]+$", var.email_from_email))
    error_message = "email_from_email must be an email address."
  }
}

# --- Marketing subscription (double opt-in, docs/auth-and-profiles.md) ---
# Off by default. While off, the API task gets no marketing settings and no
# ACTION_TOKEN_SECRET; the Brevo key is shared with notifications.

variable "enable_marketing_subscription" {
  description = "ENABLE_MARKETING_SUBSCRIPTION of the API. true also wires BREVO_API_KEY and ACTION_TOKEN_SECRET (both SSM parameters must exist), requires email_from_email and switches FRONTEND_URL to marketing_frontend_url."
  type        = bool
  default     = false
}

variable "marketing_frontend_url" {
  description = "FRONTEND_URL while marketing is on: base of the confirm (/marketing/confirm) and unsubscribe (/unsubscribe) links in emails. The stable frontend origin, never a preview deployment."
  type        = string
  default     = "https://massage-e9zb.vercel.app"

  validation {
    condition     = can(regex("^https://[a-z0-9.-]+$", var.marketing_frontend_url))
    error_message = "marketing_frontend_url must be an exact https origin such as https://app.example.com (no path, no trailing slash)."
  }
}

# --- Studio details in client emails (docs/notifications.md, section 15) ---
# Shown in the footer of client emails and on gift cards. Values live in the
# ignored terraform.tfvars (this repository is public): no default here. A
# variable left null adds no environment entry, and the email leaves that
# detail out.

variable "studio_phone" {
  description = "STUDIO_PHONE of the API: the studio's phone in client emails."
  type        = string
  default     = null

  validation {
    condition     = var.studio_phone == null || (length(trimspace(var.studio_phone)) > 0 && length(var.studio_phone) <= 40 && !can(regex("[\\r\\n]", var.studio_phone)))
    error_message = "studio_phone must be a single line of at most 40 characters."
  }
}

variable "studio_email" {
  description = "STUDIO_EMAIL of the API: the studio's contact address shown in client emails (not the sender)."
  type        = string
  default     = null

  validation {
    condition     = var.studio_email == null || can(regex("^[^@\\s,]+@[^@\\s,]+\\.[^@\\s,]+$", var.studio_email))
    error_message = "studio_email must be an email address."
  }
}

variable "studio_address" {
  description = "STUDIO_ADDRESS of the API: the studio's postal address in client emails."
  type        = string
  default     = null

  validation {
    condition     = var.studio_address == null || (length(trimspace(var.studio_address)) > 0 && length(var.studio_address) <= 200 && !can(regex("[\\r\\n]", var.studio_address)))
    error_message = "studio_address must be a single line of at most 200 characters."
  }
}

variable "studio_hours" {
  description = "STUDIO_HOURS of the API: opening hours in the footer of client emails, e.g. \"Mar – Dim, 10h – 19h\"."
  type        = string
  default     = null

  validation {
    condition     = var.studio_hours == null || (length(trimspace(var.studio_hours)) > 0 && length(var.studio_hours) <= 80 && !can(regex("[\\r\\n]", var.studio_hours)))
    error_message = "studio_hours must be a single line of at most 80 characters."
  }
}
