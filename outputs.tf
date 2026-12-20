output "event_rule_arn" {
  description = "ARN of the EventBridge rule that invokes the Lambda function"
  value       = aws_cloudwatch_event_rule.this.arn
}

output "lambda_function_arn" {
  description = "ARN of the target resolver Lambda function"
  value       = aws_lambda_function.this.arn
}

output "lambda_function_name" {
  description = "Name of the target resolver Lambda function"
  value       = aws_lambda_function.this.function_name
}
