import { integrationKindForTool, type IntegrationKind } from "./integration.js";
import type { ForgeKind } from "./git.js";

/** Service a tool call talks to, for the small logo beside its chip. */
export type ToolBrand =
  | Exclude<IntegrationKind, "gmail" | "gcal" | "gdrive">
  | "gmail"
  | "gcal"
  | "gdrive"
  | ForgeKind
  | "atlassian"
  | "notion"
  | "google";

/** Keywords checked in order, so product names win over their vendor (`jira` before `atlassian`). */
const KEYWORDS: readonly (readonly [RegExp, ToolBrand])[] = [
  [/jira/i, "jira"],
  [/confluence/i, "confluence"],
  [/bitbucket/i, "bitbucket"],
  [/atlassian/i, "atlassian"],
  [/github/i, "github"],
  [/gitlab/i, "gitlab"],
  [/azure[\s_-]?devops|dev\.azure\.com|visualstudio\.com/i, "azuredevops"],
  [/forgejo|codeberg/i, "forgejo"],
  [/gitea/i, "gitea"],
  [/linear/i, "linear"],
  [/slack/i, "slack"],
  [/sentry/i, "sentry"],
  [/grafana/i, "grafana"],
  [/miro/i, "miro"],
  [/figma/i, "figma"],
  [/incident[\s_.-]?io/i, "incidentio"],
  [/datadog/i, "datadog"],
  [/pagerduty/i, "pagerduty"],
  [/portainer/i, "portainer"],
  [/launchdarkly/i, "launchdarkly"],
  [/unleash/i, "unleash"],
  [/kubernetes|(^|[^a-z])k8s/i, "kubernetes"],
  [/gmail/i, "gmail"],
  [/google[\s_-]?calendar|gcal/i, "gcal"],
  [/google[\s_-]?drive|gdrive/i, "gdrive"],
  [/google/i, "google"],
  [/notion/i, "notion"],
  [/(^|[^a-z])aws([^a-z]|$)|amazon/i, "aws"],
];

/** Git tools that reach the forge (not local-only ones like `git_status`). */
const FORGE_GIT_TOOL = /^git_(pr|pr_[a-z]+|issue_[a-z]+|ci_logs|push|fetch|clone)$/;

const FORGE_HOSTS: readonly (readonly [RegExp, ForgeKind])[] = [
  [/bitbucket\.(org|com)|\/bitbucket\b|bitbucket\./i, "bitbucket"],
  [/gitlab\./i, "gitlab"],
  [/github\.com|github\./i, "github"],
  [/dev\.azure\.com|visualstudio\.com/i, "azuredevops"],
  [/codeberg\.org|forgejo/i, "forgejo"],
  [/gitea/i, "gitea"],
];

function keywordBrand(text: string): ToolBrand | undefined {
  for (const [re, brand] of KEYWORDS) if (re.test(text)) return brand;
  return undefined;
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function forgeFromText(text: string): ForgeKind | undefined {
  if (!text) return undefined;
  for (const [re, forge] of FORGE_HOSTS) if (re.test(text)) return forge;
  return undefined;
}

/**
 * Which service a tool call talks to, or undefined for local tools (shell, files, browser).
 * Forge git tools read the host from a URL in their arguments or result.
 */
export function toolBrand(
  name: string,
  args: Record<string, unknown> = {},
  result?: string,
): ToolBrand | undefined {
  const kind = integrationKindForTool(name);
  if (kind) return kind;

  if (FORGE_GIT_TOOL.test(name)) {
    const fromArgs = forgeFromText(
      [str(args.pull_url), str(args.url), str(args.repo), str(args.remote)].join(" "),
    );
    return fromArgs ?? forgeFromText(result?.slice(0, 4000) ?? "");
  }

  // Locus MCP meta tools name the server in their arguments.
  if (name === "mcp_call" || name === "mcp_list_tools" || name === "mcp_get_tool_info") {
    return keywordBrand(`${str(args.server)} ${str(args.tool)}`);
  }
  // Flattened MCP tools (`mcp_github_list_issues`) and provider-native ones
  // (`mcp__atlassian__getJiraIssue`) carry the service in the name.
  if (name.startsWith("mcp_") || name.includes("__")) return keywordBrand(name);
  return undefined;
}

const LABELS: Record<ToolBrand, string> = {
  jira: "Jira",
  confluence: "Confluence",
  atlassian: "Atlassian",
  bitbucket: "Bitbucket",
  github: "GitHub",
  gitlab: "GitLab",
  azuredevops: "Azure DevOps",
  gitea: "Gitea",
  forgejo: "Forgejo",
  linear: "Linear",
  slack: "Slack",
  sentry: "Sentry",
  grafana: "Grafana",
  miro: "Miro",
  figma: "Figma",
  incidentio: "incident.io",
  datadog: "Datadog",
  pagerduty: "PagerDuty",
  aws: "AWS",
  portainer: "Portainer",
  kubernetes: "Kubernetes",
  launchdarkly: "LaunchDarkly",
  unleash: "Unleash",
  gmail: "Gmail",
  gcal: "Google Calendar",
  gdrive: "Google Drive",
  google: "Google",
  notion: "Notion",
};

export function toolBrandLabel(brand: ToolBrand): string {
  return LABELS[brand];
}
