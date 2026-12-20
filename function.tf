resource "aws_cloudwatch_event_rule" "this" {
  name                = var.name
  description         = "${var.name} Scheduler"
  schedule_expression = var.cron_schedule
  state               = "ENABLED"
}

resource "aws_cloudwatch_event_target" "this" {
  target_id = var.name
  arn       = aws_lambda_function.this.arn
  rule      = aws_cloudwatch_event_rule.this.name

  depends_on = [aws_lambda_permission.this]
}

data "archive_file" "this" {
  type             = "zip"
  source_dir       = "${path.module}/source/"
  output_path      = "${path.root}/.terraform/${var.name}.zip"
  output_file_mode = "0666"
}

#tfsec:ignore:aws-lambda-enable-tracing
resource "aws_lambda_function" "this" {
  function_name    = var.name
  description      = "Updates load balancer IP targets from DNS records stored in a tag"
  filename         = data.archive_file.this.output_path
  source_code_hash = data.archive_file.this.output_base64sha256
  role             = aws_iam_role.this.arn
  runtime          = var.lambda_runtime
  handler          = "index.handler"
  architectures    = ["arm64"]
  memory_size      = 256
  timeout          = 300

  environment {
    variables = {
      FQDN_TAG          = var.fqdn_tag
      AVAILABILITY_ZONE = coalesce(var.availability_zone, "")
    }
  }

  depends_on = [
    aws_cloudwatch_log_group.this,
    aws_iam_role_policy.this,
  ]
}

#tfsec:ignore:aws-cloudwatch-log-group-customer-key
resource "aws_cloudwatch_log_group" "this" {
  name              = "/aws/lambda/${var.name}"
  retention_in_days = var.log_retention_in_days
}

resource "aws_iam_role" "this" {
  name                 = var.name
  assume_role_policy   = data.aws_iam_policy_document.this_assume.json
  permissions_boundary = var.permission_boundary
}

resource "aws_iam_role_policy" "this" {
  name   = "permissions"
  role   = aws_iam_role.this.id
  policy = data.aws_iam_policy_document.this.json
}

data "aws_iam_policy_document" "this_assume" {
  statement {
    sid     = "LambdaAssumeRole"
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }
  }
}

data "aws_iam_policy_document" "this" {
  statement {
    sid = "WriteLambdaLogs"
    actions = [
      "logs:CreateLogStream",
      "logs:PutLogEvents",
    ]
    # Lambda creates a log stream with a dynamic name under this log group.
    #tfsec:ignore:aws-iam-no-policy-wildcards
    resources = ["${aws_cloudwatch_log_group.this.arn}:*"]
  }

  # Target groups are discovered by tag at runtime, so ARNs cannot be scoped here.
  statement {
    sid = "ManageLoadBalancerTargets"
    actions = [
      "elasticloadbalancing:DescribeTags",
      "elasticloadbalancing:DescribeTargetGroups",
      "elasticloadbalancing:DescribeTargetHealth",
      "elasticloadbalancing:RegisterTargets",
      "elasticloadbalancing:DeregisterTargets",
    ]
    #tfsec:ignore:aws-iam-no-policy-wildcards
    resources = ["*"]
  }
}

resource "aws_lambda_permission" "this" {
  statement_id  = "ExecFromEvent"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.this.function_name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.this.arn
}
