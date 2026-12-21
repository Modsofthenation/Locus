import {
  COMPUTER_USE_TOOLS,
  LINK_REPO_INSTRUCTIONS,
  MANAGE_SKILL_TOOL,
  TOOL_SCHEMAS,
  type ComputerUseToolName,
} from "@locus/shared";

const CLI_GIT_TOOLS = new Set<string>([
  "git_clone",
  "git_status",
  "git_diff",
  "git_log",
  "git_branch",
  "git_commit",
  "git_fetch",
  "git_push",
  "git_pr",
  "git_ci_logs",
]);

export function isCliGitTool(name: string): name is ComputerUseToolName {
  return CLI_GIT_TOOLS.has(name);
}

export function cliGitMcpTools() {
  return COMPUTER_USE_TOOLS.filter((tool) => isCliGitTool(tool.name)).map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: TOOL_SCHEMAS[tool.name],
  }));
}

/** manage_skill as an MCP tool, so CLI agents can save Locus skills like the built-in agent. */
export function cliSkillMcpTools() {
  return [
    {
      name: MANAGE_SKILL_TOOL.name,
      description: MANAGE_SKILL_TOOL.description,
      inputSchema: MANAGE_SKILL_TOOL.parameters,
    },
  ];
}

export const CLI_SKILL_INSTRUCTIONS = `Locus skills:
You are running inside Locus. When the operator asks to add, save, or install a skill, they mean a Locus skill, not one for this CLI. Use the locus MCP server's manage_skill tool to save it to Settings → Skills, or write it into the repo as .locus/skills/<name>.md or .locus/skills/<name>/SKILL.md (front matter: title, description). Do not add skills to .kiro/, .codex/, .cursor/, or .claude/ unless the operator names that tool. If a native manage_skill call is unavailable, POST tools/call JSON-RPC to LOCUS_GIT_MCP_URL with name "manage_skill".`;

export const CLI_GIT_INSTRUCTIONS = `Locus Git integration:
${LINK_REPO_INSTRUCTIONS}
The locus_git MCP server is already connected for this turn. Use its git_branch, git_commit, git_fetch, git_push and git_pr tools for Git operations in this session's workspace. To pull or update a branch, call git_fetch with ref=<branch>: it fetches with the saved forge token and fast-forwards the local branch (shell git pull/fetch has no forge credentials and fails with "could not read Username"). Then git_branch (from=origin/<base> for new work), git_commit, git_push, and git_pr (base defaults to the repository's default branch). git_ci_logs reads the failing CI checks and condensed job logs for this session's pull request. For review feedback on a pull request, git_pr_comments reads every comment in full (git_pr_get for the diff and checks) and git_pr_comment replies, inline with path/line or on the conversation; pass pull_number or pull_url. git_issue_* tools are for issues, not pull requests. If asked whether the tools are accessible, call git_status to verify them; do not infer availability from plugin search or a guessed JavaScript API. Locus supplies saved forge credentials on the server and runs its test gate before push/PR. Paths in these tools are relative to /workspace; omit path for the primary checkout.
Some Codex CLI/model combinations fail to register a dynamically configured MCP function even though the server is connected. If a native locus_git call is unavailable, unregistered, or "not a function", do not stop or search for a plugin. Use the shell only as a transport to POST the same MCP tools/call JSON-RPC request to LOCUS_GIT_MCP_URL, then use the returned result. For PowerShell, use: $body = @{ jsonrpc="2.0"; id=1; method="tools/call"; params=@{ name="git_status"; arguments=@{} } } | ConvertTo-Json -Depth 20 -Compress; Invoke-RestMethod -Method Post -Uri $env:LOCUS_GIT_MCP_URL -ContentType "application/json" -Body $body | ConvertTo-Json -Depth 20. For a POSIX shell, use: curl -fsS -X POST "$LOCUS_GIT_MCP_URL" -H "content-type: application/json" --data '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"git_status","arguments":{}}}'. Replace only the tool name and arguments for other listed Locus Git operations. This is an MCP transport fallback, not permission to run shell Git.
The native shell is sandboxed and does not inherit Locus forge credentials. Do not retry failed shell pushes, remove sandbox proxies, inspect credential stores, or create replacement Locus sessions to publish changes. If a Locus Git tool fails, report its specific error and address that cause. Do not claim a push or PR succeeded without its tool result.
If shell tests fail with spawn EPERM, report that validation limit; the Locus push/PR test gate runs on the host and must pass before publishing.`;

export const KIRO_GIT_MCP_INSTRUCTIONS = `Locus Git:
${LINK_REPO_INSTRUCTIONS}
The locus MCP server for this turn exposes git_clone, git_status, git_diff, git_log, git_branch, git_commit, git_fetch, git_push, and git_pr. Use those for Git and pull requests so Locus can apply saved forge credentials and its test gate. Do not git stash, git checkout -b, git pull, git fetch, git push, create the PR with gh/glab, or curl GitHub/GitLab/Bitbucket with tokens from the environment: shell git has no forge credentials. To pull or update a branch, call git_fetch with ref=<branch> (it fast-forwards the local branch and reports a diverged one). Use git_branch (optional from=origin/<base>) instead of shell checkout, then git_commit, git_push, git_pr (base defaults to the repository's default branch). For review feedback on a pull request, use git_pr_comments to read every comment in full and git_pr_comment to reply (pass pull_number); git_issue_* tools are for issues, not pull requests.
These tools may need loading before the first call: load tool::locus::git_fetch (and the others) first, then call it, rather than calling before the schema is loaded.
If a native locus MCP call is unavailable, POST tools/call JSON-RPC to LOCUS_GIT_MCP_URL. For example: curl -fsS -X POST "$LOCUS_GIT_MCP_URL" -H "content-type: application/json" --data '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"git_status","arguments":{}}}'. Replace only the tool name and arguments. Do not claim a push or PR succeeded without that tool result.`;

export const CLI_CANVAS_MCP_INSTRUCTIONS = `Locus canvas MCP:
The locus_git MCP server for this turn includes playwright against the live operator canvas. After a write, call playwright (click, then screenshot). Do not npm i Playwright or write spec files. If a native MCP call is unavailable, unregistered, or "not a function", POST tools/call JSON-RPC to LOCUS_GIT_MCP_URL with name "playwright". Git tools on the same server still go through Locus gates.`;

export const CLI_REVIEW_MCP_INSTRUCTIONS = `Locus review MCP:
The locus_git MCP server for this turn includes git_pr_get, git_pr_list, git_pr_loadpath, git_pr_comment, git_pr_review, git_pr_checks, git_pr_comments, and git_ci_logs. Inspect the PR with git_pr_get before a verdict. Do not guess PASS. If a native MCP call is unavailable, POST tools/call JSON-RPC to LOCUS_GIT_MCP_URL. This turn is inspect/comment only — do not git_push.`;

export function codexMcpPrompt(kind: "git" | "canvas" | "review"): string {
  if (kind === "canvas")
    return `${CLI_CANVAS_MCP_INSTRUCTIONS}\n\n${CLI_GIT_INSTRUCTIONS}\n\n${CLI_SKILL_INSTRUCTIONS}`;
  if (kind === "review") return CLI_REVIEW_MCP_INSTRUCTIONS;
  return `${CLI_GIT_INSTRUCTIONS}\n\n${CLI_SKILL_INSTRUCTIONS}`;
}

export function kiroMcpPrompt(kind: "git" | "canvas" | "review"): string {
  if (kind === "canvas")
    return `${CLI_CANVAS_MCP_INSTRUCTIONS}\n\n${KIRO_GIT_MCP_INSTRUCTIONS}\n\n${CLI_SKILL_INSTRUCTIONS}`;
  if (kind === "review") return CLI_REVIEW_MCP_INSTRUCTIONS;
  return `${KIRO_GIT_MCP_INSTRUCTIONS}\n\n${CLI_SKILL_INSTRUCTIONS}`;
}
