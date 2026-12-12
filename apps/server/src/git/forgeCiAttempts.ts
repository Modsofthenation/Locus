/**
 * Every run of every check at one commit, re-runs included, for telling a flaky CI failure from
 * a real one (the Slack reviewer's `ciFailures.flaky`).
 *
 * GitHub: `/commits/{sha}/check-runs?filter=all` (every attempt, not only the latest). GitLab:
 * `/repository/commits/{sha}/statuses?all=true` (retried jobs included). Other forges: none.
 */
import type { CiCheckAttempt, GitForgeAccount } from "@locus/shared";
import { githubCheckRunStatus, gitlabJobStatus } from "./forgeCi.js";
import {
  forgeJson,
  githubAuthHeaders,
  gitlabAuthHeaders,
  gitlabProject,
  type ForgeFetcher,
} from "./forgeHttp.js";

export async function listGithubCheckAttempts(
  fetchFn: ForgeFetcher,
  account: GitForgeAccount,
  owner: string,
  repo: string,
  sha: string,
): Promise<CiCheckAttempt[]> {
  if (!sha) return [];
  const res = await forgeJson<{
    check_runs?: Array<{
      name?: string;
      status?: string;
      conclusion?: string | null;
      started_at?: string | null;
      completed_at?: string | null;
    }>;
  }>(
    fetchFn,
    account,
    `/repos/${owner}/${repo}/commits/${encodeURIComponent(sha)}/check-runs?filter=all&per_page=100`,
    undefined,
    githubAuthHeaders,
  );
  if (!res.ok) return [];
  return (res.json.check_runs ?? []).flatMap((row): CiCheckAttempt[] => {
    if (!row.name) return [];
    const at = row.completed_at || row.started_at || undefined;
    return [
      {
        name: row.name,
        status: githubCheckRunStatus(row.status, row.conclusion),
        ...(at ? { at } : {}),
      },
    ];
  });
}

export async function listGitlabCheckAttempts(
  fetchFn: ForgeFetcher,
  account: GitForgeAccount,
  owner: string,
  repo: string,
  sha: string,
): Promise<CiCheckAttempt[]> {
  if (!sha) return [];
  const res = await forgeJson<
    Array<{
      name?: string;
      status?: string;
      allow_failure?: boolean;
      created_at?: string | null;
      finished_at?: string | null;
    }>
  >(
    fetchFn,
    account,
    `/projects/${gitlabProject(owner, repo)}/repository/commits/${encodeURIComponent(sha)}/statuses?all=true&per_page=100`,
    undefined,
    gitlabAuthHeaders,
  );
  if (!res.ok || !Array.isArray(res.json)) return [];
  return res.json.flatMap((row): CiCheckAttempt[] => {
    if (!row.name) return [];
    const at = row.finished_at || row.created_at || undefined;
    // An allowed failure does not fail the pipeline.
    const status =
      row.allow_failure && row.status === "failed" ? "neutral" : gitlabJobStatus(row.status);
    return [{ name: row.name, status, ...(at ? { at } : {}) }];
  });
}
