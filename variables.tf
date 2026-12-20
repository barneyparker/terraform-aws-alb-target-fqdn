variable "name" {
  type        = string
  description = "Name for various resources"
}

variable "lambda_runtime" {
  type        = string
  description = "Lambda Node.js runtime identifier"
  default     = "nodejs26.x"

  validation {
    condition     = can(regex("^nodejs(1[89]|2[0-9])\\.x$", var.lambda_runtime))
    error_message = "The lambda_runtime value must be a Node.js 18+ runtime identifier, for example nodejs26.x."
  }
}

variable "availability_zone" {
  type        = string
  description = "Availability Zone to use when registering IP targets. Use 'all' for Application Load Balancers. For Network Load Balancers with targets outside the VPC, specify an Availability Zone, or use an empty string to omit the parameter for targets inside the VPC."
  default     = "all"
}

variable "log_retention_in_days" {
  type        = number
  description = "Days to keep logs"
  default     = 7
}

variable "permission_boundary" {
  type        = string
  description = "IAM Role Permission Boundary Policy"
  default     = null
}

variable "cron_schedule" {
  type        = string
  description = "Cron schedule for the target manager function"
  default     = "cron(0/5 * * * ? *)"
}

variable "fqdn_tag" {
  type        = string
  description = "Tag to use for FQDNs"
  default     = "FQDN"
}
