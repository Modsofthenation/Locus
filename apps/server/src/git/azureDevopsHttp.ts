/**
 * Azure DevOps REST plumbing shared by the forge adapter (`azureDevopsForge.ts`) and the review
 * calls (`azureDevopsReview.ts`): the host account, `api-version`, and `<org>/<project>` owners.
 */
import type { GitForgeAccount } from "@locus/shared";
import { azureDevOpsAuthHeaders, forgeJson, type ForgeFetcher } from "./forgeHttp.js";

const API = "api-version=7.1";

function azHostAccount(account: GitForgeAccount): GitForgeAccount {
  try {
    const url = new URL(account.apiBaseUrl);
    return { ...account, apiBaseUrl: `${url.protocol}//${url.host}` };
  } catch {
    return { ...account, apiBaseUrl: "https://dev.azure.com" };
  }
}

export function azJson<T>(
  fetchFn: ForgeFetcher,
  account: GitForgeAccount,
  path: string,
  init?: RequestInit,
  maxBody?: number,
) {
  const suffix = path.includes("?") ? `&${API}` : `?${API}`;
  return forgeJson<T>(
    fetchFn,
    azHostAccount(account),
    `${path}${suffix}`,
    init,
    azureDevOpsAuthHeaders,
    maxBody,
  );
}

export function orgOf(account: GitForgeAccount, owner: string): { org: string; project: string } {
  const bits = owner.split("/").filter(Boolean);
  if (bits.length >= 2) return { org: bits[0]!, project: bits[1]! };
  try {
    const url = new URL(account.apiBaseUrl);
    const seg = url.pathname
      .replace(/^\/+|\/+$/g, "")
      .split("/")
      .find((part) => part && part !== "_apis");
    if (seg) return { org: seg, project: bits[0] || seg };
  } catch {
    /* fall through */
  }
  if (account.username?.trim()) {
    return { org: account.username.trim(), project: bits[0] || account.username.trim() };
  }
  return { org: bits[0] || "", project: bits[0] || "" };
}

export function repoPath(account: GitForgeAccount, owner: string, repo: string): string {
  const { org, project } = orgOf(account, owner);
  return `/${org}/${encodeURIComponent(project)}/_apis/git/repositories/${encodeURIComponent(repo)}`;
}

export function refName(raw?: string): string {
  return (raw ?? "").replace(/^refs\/heads\//, "");
}

export function azurePullUrl(
  account: GitForgeAccount,
  owner: string,
  repo: string,
  id: number,
): string {
  const { org, project } = orgOf(account, owner);
  return `https://dev.azure.com/${org}/${encodeURIComponent(project)}/_git/${encodeURIComponent(repo)}/pullrequest/${id}`;
}

/** Azure paths start with `/`; PR files and findings don't. */
export function azPath(raw?: string): string {
  return (raw ?? "").replace(/^\/+/, "");
}
