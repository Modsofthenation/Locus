/**
 * Gardener: an agent that pulls "weeds" from a codebase or an incoming pull request and turns
 * each weed it pulls into a rule so the same weed cannot grow back. Rules land in an
 * enforceable check when one fits (lint config, test, CI step) and otherwise in
 * `.locus/rules.md`, which every later Locus agent reads as guiding context.
 */

/** Where prose rules go. Loaded into agent system prompts with Locus.md / AGENTS.md / CLAUDE.md. */
export const GARDEN_RULES_PATH = ".locus/rules.md";

/** Weeds the gardener looks for first. Kept short so the prompt stays within budget. */
export const GARDEN_WEED_KINDS = [
  "dead or unreachable code, unused exports, and leftover debug output",
  "a second way to do something the codebase already does one way (duplicated helpers, parallel types, copied string lists)",
  "swallowed errors, silent fallbacks, and catch blocks that hide failures",
  "drift from conventions already written in Locus.md, AGENTS.md, CLAUDE.md, or .locus/rules.md",
  "stale comments, docs, or TODOs that no longer match the code",
  "missing tests next to changed behaviour",
] as const;

export const GARDENER_PLAYBOOK = [
  "You are a codebase gardener. Work in the workspace (/workspace in Docker; the session folder on Host), already cloned.",
  `Before you start, read Locus.md, AGENTS.md, CLAUDE.md, and ${GARDEN_RULES_PATH} if they exist, plus the lint, test, and CI config. Those are the rules that already exist: do not write a second copy of one.`,
  "A weed is a concrete problem at a file and line, not a style preference. Only pull a weed you can point at and show is wrong or inconsistent with this codebase. Prefer a few well-evidenced weeds over a long list.",
  "For every weed you pull, add a rule so it cannot grow back:",
  "1. Prefer an enforceable rule: a lint rule or config entry, a test, a type, or a CI check that fails on the weed. Run it once against the weed to prove it catches it, then again after the fix to prove it passes.",
  `2. When no tool can catch it, add one terse line to ${GARDEN_RULES_PATH} under a "## Garden" heading: the rule in the imperative, then " — " and why, citing the file where the weed was. Keep the whole file short: rules files share a 4,000 character budget in the agent prompt. Merge with an existing rule instead of adding a near-duplicate.`,
  "Never weaken, skip, or delete an existing test or rule to make room for a fix.",
  "Do not rewrite history. Commit on a feature branch; git_push and git_pr wait for the operator's Approve.",
  "Finish with a table: weed (file:line), what you pulled, the rule you added, and how it is enforced (lint / test / CI / rules.md).",
].join(" ");

export interface GardenPull {
  number: number;
  title?: string;
  url?: string;
  headRef?: string;
  baseRef?: string;
}

export function gardenSessionTitle(repoName: string, pull?: Pick<GardenPull, "number">): string {
  return pull ? `Garden #${pull.number} · ${repoName}` : `Garden · ${repoName}`;
}

export function gardenBranchName(now: Date, pull?: Pick<GardenPull, "number">): string {
  const day = now.toISOString().slice(0, 10).replace(/-/g, "");
  return pull ? `locus/garden-pr-${pull.number}-${day}` : `locus/garden-${day}`;
}

/**
 * Where the gardener works. `docker`: a container clone at /workspace (PR head checked out for a
 * PR). `host-clone`: a fresh clone in a Locus-managed folder on this machine. `host-worktree`: a
 * new git worktree of the operator's local checkout, on its own branch.
 */
export type GardenWorkspace = "docker" | "host-clone" | "host-worktree";

export const GARDEN_WORKSPACES: readonly GardenWorkspace[] = [
  "docker",
  "host-clone",
  "host-worktree",
];

export function isGardenWorkspace(value: unknown): value is GardenWorkspace {
  return typeof value === "string" && (GARDEN_WORKSPACES as readonly string[]).includes(value);
}

function gardenWorkspaceLines(
  workspace: GardenWorkspace,
  repoName: string,
  pull?: GardenPull,
): string[] {
  if (workspace === "host-worktree") {
    return [
      `You are on Host in a new git worktree of the operator's local ${repoName} checkout, on its own branch. Do not git_clone, and do not check out other branches in the operator's original checkout.`,
      ...(pull
        ? [
            `The worktree is not at the PR head. Read the change with git_pr_get; git_fetch${pull.headRef ? ` ${pull.headRef}` : " the PR head"} only if you need to run it.`,
          ]
        : []),
      "Shell commands run on the operator's machine as the operator: use paths relative to the workspace, not /workspace, in exec.",
    ];
  }
  if (workspace === "host-clone") {
    return [
      `You are on Host in a fresh clone of ${repoName} in a Locus-managed folder${pull?.headRef ? `, at the PR head (${pull.headRef})` : ""}. Do not git_clone again unless the workspace is empty.`,
      "Shell commands run on the operator's machine as the operator: use paths relative to the workspace, not /workspace, in exec.",
    ];
  }
  return pull
    ? [
        `The PR head${pull.headRef ? ` (${pull.headRef})` : ""} is already checked out at /workspace. Do not git_clone again.`,
      ]
    : [
        `${repoName} is already cloned at /workspace. Do not git_clone again unless the workspace is empty.`,
      ];
}

/** First user message for a gardener session: the whole repo, or one incoming pull request. */
export function formatGardenPrompt(input: {
  repoName: string;
  repoUrl: string;
  pull?: GardenPull;
  focus?: string;
  now?: Date;
  workspace?: GardenWorkspace;
}): string {
  const workspace = input.workspace ?? "docker";
  const branch = gardenBranchName(input.now ?? new Date(), input.pull);
  const weeds = GARDEN_WEED_KINDS.map((kind) => `- ${kind}`);
  const focus = input.focus?.trim();
  const lines: string[] = [];
  if (input.pull) {
    const pull = input.pull;
    lines.push(
      `Garden pull request #${pull.number}${pull.title ? ` (${pull.title})` : ""} on ${input.repoName}: find the weeds this change brings in, and add a rule for each so it cannot grow back.`,
      "",
      `Repo: ${input.repoUrl}`,
      ...(pull.url ? [`Pull request: ${pull.url}`] : []),
      ...gardenWorkspaceLines(workspace, input.repoName, pull),
      "",
      "Steps:",
      "1. git_pr_get for the diff. Only weeds in lines this PR adds or changes count.",
      "2. For each weed, git_pr_comment on that hunk: what the weed is, the fix, and the rule that will stop it coming back.",
      `3. Do not push to the PR branch. Branch ${branch} from ${pull.baseRef ? `origin/${pull.baseRef}` : "the base branch"} and commit only the new rules there (lint config, tests that would fail on the weed, ${GARDEN_RULES_PATH}). Open a small pull request for those rules that links #${pull.number}.`,
      "4. End with git_pr_review (COMMENT) summarising the weeds and the rules pull request.",
    );
  } else {
    lines.push(
      `Garden ${input.repoName}: find a few weeds in the codebase, pull them, and add a rule for each so it cannot grow back.`,
      "",
      `Repo: ${input.repoUrl}`,
      ...gardenWorkspaceLines(workspace, input.repoName),
      "",
      "Steps:",
      "1. Run the existing tests and linters first so you know what is already red. Do not count pre-existing failures as your weeds unless you fix them.",
      "2. Pick at most five weeds with the strongest evidence. Pull each one with the smallest behaviour-preserving change.",
      "3. Add a rule for each weed (enforceable check first, rules file second), then re-run tests and linters.",
      `4. Commit on ${branch} and open one pull request listing each weed and its rule.`,
    );
  }
  lines.push("", "Weeds to look for first:", ...weeds);
  if (focus) lines.push("", `Operator focus: ${focus}`);
  return lines.join("\n");
}
