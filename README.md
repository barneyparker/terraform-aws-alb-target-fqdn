# Terraform AWS ALB Target FQDN

This module keeps load balancer IP target groups in sync with DNS by looking up the
FQDN stored in a tag on each target group. It runs on a schedule in a Lambda function.

For each `ip` target group that has the configured tag (default `FQDN`):

1. Resolves A or AAAA records according to the target group's IP address type.
2. Registers any resolved addresses that are not already targets.
3. Deregisters any existing targets that are no longer returned by DNS.

Independent network calls are run with bounded concurrency: `DescribeTags` batches are
fetched in parallel, and each target group resolves DNS and reads current targets in
parallel. Updates within a target group register new targets before deregistering stale
ones.

The Lambda handler is a dependency-free ES module (`source/index.mjs`) with JSDoc types
sourced from the AWS SDK for JavaScript v3 and `@types/aws-lambda`. It has no build or
transpile step and uses the AWS SDK v3 included in the Node.js Lambda runtime.

## Usage

```hcl
module "resolver" {
  source = "github.com/barneyparker/terraform-aws-alb-target-fqdn"

  name = "FQDN-Resolver"
}
```

Tag a target group with the FQDN to resolve:

```hcl
resource "aws_lb_target_group" "example" {
  # ...
  target_type = "ip"

  tags = {
    FQDN = "example.com"
  }
}
```

## Requirements

| Name | Version |
|------|---------|
| terraform | >= 0.13.0 |
| aws | >= 6.58.0 |
| archive | >= 2.2.0 |

## Inputs

| Name | Description | Type | Default | Required |
|------|-------------|------|---------|:--------:|
| name | Name for the Lambda function, IAM role, EventBridge rule and archive | `string` | n/a | yes |
| lambda\_runtime | Lambda Node.js runtime identifier | `string` | `"nodejs26.x"` | no |
| availability\_zone | Availability Zone to use when registering IP targets. Use `all` for ALBs. For NLBs with targets outside the VPC, specify an Availability Zone, or use an empty string to omit the parameter for targets inside the VPC. | `string` | `"all"` | no |
| log\_retention\_in\_days | Number of days to retain logs | `number` | `7` | no |
| permission\_boundary | ARN of the IAM policy to use as a permission boundary for the role | `string` | `null` | no |
| cron\_schedule | Schedule expression for the Lambda function | `string` | `"cron(0/5 * * * ? *)"` | no |
| fqdn\_tag | Tag to use to identify the FQDN to resolve | `string` | `"FQDN"` | no |

## Outputs

| Name | Description |
|------|-------------|
| event\_rule\_arn | ARN of the EventBridge rule that invokes the Lambda function |
| lambda\_function\_arn | ARN of the target resolver Lambda function |
| lambda\_function\_name | Name of the target resolver Lambda function |

## Notes

- The module only processes target groups with `target_type = "ip"`.
- `lambda_runtime` defaults to `nodejs26.x`; override it if your account or region does not yet support that runtime.
- If DNS resolution or an update fails for a target group, its existing targets are left unchanged where possible, the remaining target groups are still processed, and the invocation reports an aggregate error at the end.

## Development

The Lambda handler has no runtime dependencies and no build step; it uses the AWS SDK for
JavaScript v3 included in the Lambda Node.js runtime. Type checking and tests use optional
development tooling:

```sh
npm install
npm test
npm run typecheck
```
