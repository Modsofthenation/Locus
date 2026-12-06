# Managed cloud sandboxes

Locus can create a private, disposable sandbox on Daytona, E2B, Modal, or Runloop. Locus runs the agent and applies its model and tool settings. The provider hosts the Linux workspace and the Locus worker. Choose a configured worker under **New agent → Where**. Stop or expiry deletes the workspace, so commit or export work you want to keep.

## Start from the composer

Choose **New agent → Where → Set up cloud**, then choose **E2B**, **Daytona**, **Modal**, or **Runloop**. Locus keeps your task, repository, and model while you set up the provider. Choose **Back to task** to edit them. Enter the provider credentials and profile identifier, review the session compute limit, and choose **Verify and launch**. Locus checks access to the profile with your credentials before saving it. Starting the agent provisions the billable sandbox.

E2B can use a prebuilt release template or build one in the app. Daytona, Modal, and Runloop use profiles you prepare in your provider account. See [Prepare a profile](#prepare-a-profile).

## E2B quick setup

1. In **New agent → Where**, select **Set up cloud**. In Lite UI, open **More options** first.
2. Paste your E2B project API key. The key needs template read and sandbox create, commands, list, and kill access. Add template build access if you want to build your own.
3. Review the hourly upper bound and session compute limit. If the release supplies a current reference rate, use it only if it covers your account's all-in rate. Open **Advanced options** to enter your own rate or change the compute limit. Locus estimates one 15-minute sandbox plus two minutes for teardown and defaults the session limit to that estimate.
4. Choose **Verify and launch**. Locus checks your key, saves the worker, and starts your agent with the current prompt, repository, and model. The saved worker is available under **Where** for later agents.

Locus uses the published template for your app release when available. If the release template is unavailable, the custom template fields appear automatically. To switch from a prebuilt template, open **Advanced options → Use a custom template**. Build in your E2B project or paste the ID of an existing template with the worker installed.

### Custom E2B templates

Custom templates are also available under **Settings → Workers → E2B**. Choose a size and select **Build template**. Keep **Include Claude Code and Codex CLIs** enabled for those providers. Locus uploads the bundled worker and shows the build log, then fills in the template ID. Builds typically take 3–8 minutes. Settings offers **Rebuild template** after an app upgrade for templates built in the app.

The template uses Node 22 on Debian bookworm with git, ripgrep, Python, Chromium, and the git credential helper, with optional agent CLIs. In a checkout, Locus bundles the worker into its data cache. A packaged app ships the worker bundle. Use `LOCUS_WORKER_BUNDLE` to override the path.

### Release publishing

Set the GitHub repository variable `LOCUS_PUBLISH_E2B=true` and configure these Actions secrets and variables:

| Setting | Value |
| --- | --- |
| `E2B_RELEASE_API_KEY` (secret) | Key for the project that builds and publishes the template |
| `E2B_SMOKE_API_KEY` (secret) | Key for a separate consumer project with template read and sandbox lifecycle access |
| `E2B_SMOKE_HOURLY_USD`, `E2B_SMOKE_LIMIT_USD` (variables) | Reviewed all-in hourly upper bound and maximum USD for the live five-minute smoke run |
| `E2B_RELEASE_HOURLY_USD`, `E2B_RELEASE_RATE_VERIFIED_ON` (optional variables) | All-in reference hourly rate for the release's 2 vCPU, 2 GiB preset and date checked, in YYYY-MM-DD format |

The tag workflow builds and publishes the template, then verifies access from the consumer project. It checks private gateway authentication, shell and file access, and confirmed teardown before attaching `e2b-worker.json` to the GitHub release. Its log reports time to the first shell command. The app offers manual rate entry when the reference rate is missing or over 30 days old.

## Prepare a profile

For Daytona, Modal, and Runloop, or to use your own E2B template, build the worker image from this repository using [the worker build instructions](../images/worker/README.md). Install it in a Linux profile for the selected provider. The image must include the current worker at `/opt/locus/packages/worker/src/main.ts` and its `tsx` launcher at `/opt/locus/node_modules/.bin/tsx`. Leave TCP 7421 available to the provider's authenticated HTTP gateway. Locus starts the worker and supplies its per-sandbox token. For E2B and Daytona, leave port 7421 free in the template or snapshot so the worker can bind after creation.

| Provider | Profile | Credentials and scope |
| --- | --- | --- |
| Daytona | Existing Linux snapshot with zero GPUs | API key with snapshot read, sandbox create, process execute, preview, and sandbox delete permissions. Region is optional. [Sandbox lifecycle](https://www.daytona.io/docs/en/sandboxes/) · [Preview authentication](https://www.daytona.io/docs/en/preview/) |
| E2B | Existing template ID with a current envd in the default E2B Cloud control plane | Project API key with template read and sandbox create, commands, list, and kill access. Private traffic is required. [Sandbox lifecycle](https://e2b.dev/docs/sandbox) · [Private traffic](https://e2b.dev/docs/network/restrict-public-access) |
| Modal | Existing built image ID (`im-…`) and app in environment `main`. Locus requests and limits the sandbox to 1 CPU and 1 GiB RAM | Workspace token ID and token secret with access to the app, image, sandboxes, and connect tokens. Region is optional. [Sandbox configuration](https://modal.com/docs/sdk/js/latest/Sandbox) · [Connect tokens](https://modal.com/docs/guide/sandbox-networking) |
| Runloop | Existing blueprint ID. Locus requests the `SMALL` instance size | API key with blueprint read, devbox create, list, retrieve, shutdown, and authenticated tunnel access. [Lifetime](https://docs.runloop.ai/docs/devboxes/start-stop) · [Tunnels](https://docs.runloop.ai/docs/devboxes/tunnels) |

For provider profiles that preserve the container's default command, derive an image that waits for Locus to launch the worker.

```dockerfile
FROM registry.example.com/locus-worker:VERSION
CMD ["sleep", "infinity"]
```

- **Daytona** uses a [snapshot built from the registry image](https://www.daytona.io/docs/en/snapshots/). Create it in the account and region where Locus will provision.
- **E2B** can use a [template built from a registry image](https://docs.e2b.dev/template/quickstart) instead of the Settings build. Use an idle start command such as `sleep infinity` and configure readiness without binding port 7421. Copy the template ID. Locus starts `/opt/locus/locus-worker.mjs` with `node` when the template has it, and otherwise the image's source tree with `tsx`.
- **Modal** uses a built image. Import the registry image with `client.images.fromRegistry(imageTag)`, call `.build(app)` for an existing app, then copy the returned `imageId`. [Modal Image SDK](https://modal.com/docs/sdk/js/latest/Image)
- **Runloop** uses a [blueprint built from a Dockerfile](https://docs.runloop.ai/docs/devboxes/blueprints/dockerfile-customization). Copy the blueprint ID. Locus supplies the devbox entrypoint at launch.

## Configure Locus

1. Add the provider in **Settings → Workers** and enter its profile and credentials. Locus stores the provider secret in its vault.
2. Enter a conservative all-in hourly USD upper bound for that profile and account. Include the applicable billable increments, disk, network, minimum charges, and provider fees. Enter the verification date and a session compute limit. Locus rejects a new lease when the rate is older than 30 days or the remaining limit cannot cover the lease. Review provider account quotas and egress rules when choosing the profile.
3. Set the maximum runtime from 1 to 60 minutes. Locus requests that deadline from the provider and stops sending guest requests at its locally recorded deadline. The quote includes two extra minutes for billing and teardown. Set **Max concurrent guests** to control the number of outstanding leases, including those awaiting cleanup. The default is one.
4. Use **Verify profile** to check access to the configured resource without launching a billable sandbox. Save the worker and select it when creating a new agent.

Locus journals the quote before provisioning. After confirmed teardown, the journal retains an estimate based on the locked rate and elapsed time through teardown. It uses that estimate when checking the remaining session compute allowance. These controls depend on the operator's pricing inputs. The estimate can differ from the provider invoice. Global, project, and automation model budgets still use the existing model ledger.

Each deployment serves one Host guest over the provider's authenticated HTTPS gateway. Locus can execute shell commands and use files and Git through the worker. Browser tooling depends on the installed worker image and provider gateway. Provisioned profiles use an ephemeral workspace. Persistent volumes, pause and resume, GPUs, Docker and VM nesting, and automatic provider placement are outside this rollout.

## Recover a failed sandbox

If Locus restarts, it attempts to terminate provisioned sandboxes. The gateway and worker tokens live only in memory. Locus keeps the resource ID or discovery marker, the worker ID, and the estimate in `compute-sandboxes.json`. If Stop fails or the provider is unavailable, keep the original worker configuration and provider account accessible. Locus retries and reports pending resources through the chat and the local operator endpoint `GET /api/workers/compute/cleanup`. A provider listing that returns no match after an ambiguous create leaves the local record pending.

## Run a live smoke test

The default test suite uses mocks. The live test launches one five-minute sandbox. Set these environment variables for the test process and use a dedicated journal directory.

| Variable | Value |
| --- | --- |
| `LOCUS_SANDBOX_LIVE_SMOKE` | `I_ACCEPT_PROVIDER_CHARGES` |
| `LOCUS_SANDBOX_SMOKE_PROVIDER` | `daytona`, `e2b`, `modal`, or `runloop` |
| `LOCUS_SANDBOX_SMOKE_API_KEY` | The API key or Modal token secret |
| `LOCUS_SANDBOX_SMOKE_TEMPLATE` | The configured profile identifier |
| `LOCUS_SANDBOX_SMOKE_HOURLY_USD` and `LOCUS_SANDBOX_SMOKE_LIMIT_USD` | The reviewed hourly upper bound and explicit maximum USD |
| `LOCUS_SANDBOX_SMOKE_DATA_DIR` | A writable directory for the smoke-test journal |
| `LOCUS_SANDBOX_SMOKE_TOKEN_ID`, `LOCUS_SANDBOX_SMOKE_APP` | Required for Modal |
| `LOCUS_SANDBOX_SMOKE_REGION` | Optional for Daytona and Modal |

```sh
npx vitest run apps/server/src/session/sandboxLive.test.ts
```

The test verifies worker authentication, shell execution, workspace file access, and confirmed provider cleanup. If cleanup fails, find the tracking ID in `compute-sandboxes-smoke.json` and resolve it through the provider before running another smoke test.
