/**
 * `uploadSarif`: send a SARIF log to GitHub code scanning
 * (`POST /repos/{owner}/{repo}/code-scanning/sarifs`), gzipped and base64-encoded as the API
 * requires. GitHub only; the token needs `security_events` (classic) or "Code scanning alerts:
 * write" (fine-grained), and private repos need GitHub Advanced Security.
 */
import { gzipSync } from "node:zlib";
import type { GitForgeAccount } from "@locus/shared";
import { fail, forgeJson, githubAuthHeaders, type ForgeFetcher } from "./forgeHttp.js";

export interface SarifUploadInput {
  commitSha: string;
  /** `refs/pull/<n>/head` for a PR, so alerts show on it. */
  ref: string;
  sarif: Record<string, unknown>;
  toolName?: string;
}

/** Returns GitHub's upload id, for `GET .../code-scanning/sarifs/{id}`. */
export async function uploadGithubSarif(
  fetchFn: ForgeFetcher,
  account: GitForgeAccount,
  owner: string,
  repo: string,
  input: SarifUploadInput,
): Promise<{ id?: string }> {
  if (account.kind !== "github") {
    throw new Error(`Code scanning uploads are not supported on ${account.kind}`);
  }
  const sarif = gzipSync(Buffer.from(JSON.stringify(input.sarif))).toString("base64");
  const res = await forgeJson<{ id?: string }>(
    fetchFn,
    account,
    `/repos/${owner}/${repo}/code-scanning/sarifs`,
    {
      method: "POST",
      body: JSON.stringify({
        commit_sha: input.commitSha,
        ref: input.ref,
        sarif,
        ...(input.toolName ? { tool_name: input.toolName } : {}),
      }),
    },
    githubAuthHeaders,
  );
  if (!res.ok) throw fail({ status: res.status } as Response, res.text);
  return res.json.id ? { id: res.json.id } : {};
}
