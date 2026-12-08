# `locus/worker`

`locus-worker` packaged for **provisioned compute** (ECS Fargate). Settings → Workers → **Fargate** points at a task definition that runs this image; every chat placed on that worker gets its own task. The task is the sandbox, so the agent runs as a Host guest inside it (Fargate has no Docker daemon or KVM). Stop and the idle reaper `StopTask` it.

```bash
docker build -f images/worker/Dockerfile -t locus/worker:0.34.0 .   # from the repo root
```

`--build-arg INSTALL_AGENT_CLIS=0` skips the Claude Code / Codex CLIs.

Daytona, E2B, Modal, and Runloop profiles use the same image with a provider-authenticated gateway. E2B can skip this image: Settings → Workers → E2B → **Build template** builds an equivalent template from the app's bundled worker. [Managed sandbox setup](../../docs/managed-sandboxes.md).

## Deploy the Fargate stack

The [CloudFormation template](fargate-stack.yml) creates the ECS cluster, task definition, execution role, log group, public subnet and security group. The security group allows worker HTTPS on TCP 7421 from your public IPv4 address only. The stack outputs an IAM policy for Locus and the worker configuration to paste into the desktop app.

From the repository root, set `LOCUS_TAG` to a release that published a worker image, `LOCUS_OPERATOR_IPV4` to the public IPv4 address of the machine running Locus, and deploy:

```bash
aws cloudformation deploy \
  --region us-east-1 \
  --stack-name locus-workers \
  --template-file images/worker/fargate-stack.yml \
  --capabilities CAPABILITY_IAM \
  --parameter-overrides \
    "OperatorCidr=${LOCUS_OPERATOR_IPV4}/32" \
    "WorkerImage=ghcr.io/modsofthenation/local-agents/worker:${LOCUS_TAG}"
```

The cloud worker workflow publishes a Linux x86 image for each release tag. Maintainers must set the GHCR package visibility to **Public** once so Fargate can pull it. You can also pass an image digest or your own same-account ECR image as `WorkerImage`.

Attach `OperatorPolicyArn` from the stack outputs to the IAM user whose access key Locus will use, or pass `OperatorUser=<existing-name>` at deployment to attach it. Locus uses this key to run and stop ECS tasks and look up their public IPv4 addresses. The ECS task itself has no IAM task role.

```bash
aws cloudformation describe-stacks \
  --region us-east-1 --stack-name locus-workers \
  --query 'Stacks[0].Outputs[?OutputKey==`WorkerConfig`].OutputValue | [0]' \
  --output text
```

In **New agent → Where → Set up cloud → AWS Fargate**, paste the JSON and enter the IAM access key ID and secret. **Verify and launch** checks the cluster and task definition and launches the agent. You can also import the JSON under **Settings → Workers**. Reimport the output after stack updates that replace the task definition. Update `OperatorCidr` if your public IP changes. Stop active agents before you delete the stack.

## Manual AWS setup

1. Push the image to ECR (`locus-worker:0.34.0`).
2. Fill in `ACCOUNT_ID` / `REGION` in [`task-definition.json`](task-definition.json) and register it: `aws ecs register-task-definition --cli-input-json file://images/worker/task-definition.json`. The container **must** be named `worker` — Locus overrides its environment by that name.
3. Create the cluster (`aws ecs create-cluster --cluster-name locus`) and pick a subnet with a route to the internet (public subnet; Locus sets `assignPublicIp`). The security group must allow inbound **TCP 7421** from the machine running Locus.
4. IAM for the access key Locus uses: `ecs:RunTask`, `ecs:DescribeTasks`, `ecs:DescribeTaskDefinition`, `ecs:ListTasks`, `ecs:StopTask`, `ecs:TagResource` on the cluster/task definition, plus `iam:PassRole` on the task execution role. Enable **Connect to the task’s public IPv4 address** for desktops outside the VPC and grant `ec2:DescribeNetworkInterfaces` for the lookup.

Then add the worker in Settings → Workers → Fargate (region, cluster, task definition ARN, subnet, security group, sizes). New agent → **Where** → that worker. No other choices: the chat opens immediately and the boot list shows *Start cloud task → Connect agent → Ready*.

## What Locus injects per task

| Variable | Purpose |
|----------|---------|
| `LOCUS_WORKER_TOKEN` | Per-task bearer token |
| `LOCUS_WORKER_TLS_CERT_B64` / `LOCUS_WORKER_TLS_KEY_B64` | TLS identity minted by the control plane, so the cert fingerprint is pinned before the task starts (no trust-on-first-use over the internet) |
| `LOCUS_WORKER_ALLOW_HOST=1` | Host guests in the task |

The worker removes the token and TLS variables from its environment after reading them, so guest commands and CLI agents do not inherit them. Model keys never go to the task for the native loop; CLI providers receive their key per turn over the pinned channel.
