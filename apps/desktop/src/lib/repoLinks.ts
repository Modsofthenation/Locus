import { toHttpsRemoteUrl, type ForgeKind, type LinkedRepo } from "@locus/shared";

/** Browser URL for a clone remote (`git@…`/`….git` → https page), or undefined. */
export function repoWebUrl(url: string): string | undefined {
  const https = toHttpsRemoteUrl(url).replace(/\.git$/i, "");
  return /^https:\/\//i.test(https) ? https : undefined;
}

type RepoAddress = { checkout: Pick<LinkedRepo["checkout"], "url" | "forge"> };

function encodePath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

/** The forge's page for one file, at the picked lines. */
export function repoFileUrl(
  repo: RepoAddress,
  ref: string,
  path: string,
  lines?: { from: number; to: number },
): string | undefined {
  const base = repoWebUrl(repo.checkout.url);
  if (!base) return undefined;
  const at = encodePath(ref);
  const file = encodePath(path);
  const range = lines && lines.to > lines.from ? lines : undefined;
  const kind: ForgeKind = repo.checkout.forge;
  if (kind === "gitlab") {
    const hash = lines ? `#L${lines.from}${range ? `-${range.to}` : ""}` : "";
    return `${base}/-/blob/${at}/${file}${hash}`;
  }
  if (kind === "bitbucket") {
    const hash = lines ? `#lines-${lines.from}${range ? `:${range.to}` : ""}` : "";
    return `${base}/src/${at}/${file}${hash}`;
  }
  if (kind === "azuredevops") {
    const query = new URLSearchParams({ path: `/${path}`, version: `GB${ref}` });
    if (lines) {
      query.set("line", String(lines.from));
      query.set("lineEnd", String(lines.to + 1));
      query.set("lineStartColumn", "1");
      query.set("lineEndColumn", "1");
    }
    return `${base}?${query.toString()}`;
  }
  const hash = lines ? `#L${lines.from}${range ? `-L${range.to}` : ""}` : "";
  if (kind === "gitea" || kind === "forgejo") return `${base}/src/branch/${at}/${file}${hash}`;
  return `${base}/blob/${at}/${file}${hash}`;
}

/** The forge's page for one commit. */
export function repoCommitUrl(repo: RepoAddress, sha: string): string | undefined {
  const base = repoWebUrl(repo.checkout.url);
  if (!base) return undefined;
  if (repo.checkout.forge === "gitlab") return `${base}/-/commit/${sha}`;
  if (repo.checkout.forge === "bitbucket") return `${base}/commits/${sha}`;
  return `${base}/commit/${sha}`;
}
