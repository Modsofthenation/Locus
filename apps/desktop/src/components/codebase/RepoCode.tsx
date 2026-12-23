import { useDeferredValue, useEffect, useMemo, useState } from "react";
import {
  forgeLabel,
  type LinkedRepo,
  type PullCommit,
  type RepoFileText,
  type RepoTree,
} from "@locus/shared";
import { EmptyHint } from "@/components/layout/EmptyHero";
import { IconChevron, IconMore, IconRefresh } from "@/components/layout/Icons";
import { MenuItem, OverflowMenu } from "@/components/layout/OverflowMenu";
import { SearchField } from "@/components/layout/SearchField";
import { Select } from "@/components/layout/Select";
import { Skeleton } from "@/components/layout/Skeleton";
import { api } from "@/lib/api";
import { setCodePlace, useCodebaseNav } from "@/lib/codebaseNav";
import { showNotice } from "@/lib/notice";
import { repoCommitUrl, repoFileUrl } from "@/lib/repoLinks";
import { repoMarkdown } from "@/lib/repoMarkdown";
import { formatAgo } from "@/lib/timeAgo";
import {
  buildWorkspaceTree,
  filterWorkspaceTree,
  flattenVisibleWorkspaceRows,
  WORKSPACE_FILTER_MAX_NODES,
} from "@/lib/workspaceTree";
import { useStore } from "@/state/store";
import { ErrorBanner, Markdown, SplitPane } from "./codebaseShared";
import { CodeView, type LineRange } from "./CodeView";
import type { RepoActions } from "./useRepoActions";

/** The server reads files up to this size. */
const MAX_FILE_BYTES = 256 * 1024;
/** More rows than this in the tree slow the pane down; the filter finds the rest. */
const MAX_TREE_ROWS = 2_000;

const messageOf = (err: unknown, fallback: string) =>
  err instanceof Error ? err.message : fallback;

function parentsOf(path: string): string[] {
  const parts = path.split("/");
  return parts.slice(1).map((_, index) => parts.slice(0, index + 1).join("/"));
}

function rangeLabel(range: LineRange): string {
  return range.from === range.to ? `line ${range.from}` : `lines ${range.from}-${range.to}`;
}

async function copy(text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text);
    showNotice(`Copied ${what}`);
  } catch {
    showNotice(`Could not copy ${what}`);
  }
}

/** Browse the repo at any branch without cloning it. */
export function RepoCode({ repo, actions }: { repo: LinkedRepo; actions: RepoActions }) {
  const { dispatch } = useStore();
  const nav = useCodebaseNav();
  const place = nav.code[repo.id] ?? { ref: "", path: "" };
  const { ref, path } = place;
  const [branches, setBranches] = useState<string[]>([]);
  const [tree, setTree] = useState<RepoTree | null>(null);
  const [treeError, setTreeError] = useState<string | null>(null);
  const [file, setFile] = useState<RepoFileText | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [query, setQuery] = useState("");
  const [opened, setOpened] = useState<Set<string>>(() => new Set(parentsOf(path)));
  const [range, setRange] = useState<LineRange | null>(null);
  const [view, setView] = useState<"preview" | "source" | "history">("preview");
  const words = useDeferredValue(query.trim());

  useEffect(() => {
    let cancelled = false;
    void api
      .repoBranches(repo.id)
      .then((list) => {
        if (!cancelled) setBranches(list.branches);
      })
      // The branch in use still shows without the list of others.
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [repo.id]);

  useEffect(() => {
    let cancelled = false;
    setTree(null);
    setTreeError(null);
    void api
      .repoTree(repo.id, ref || undefined, { fresh: retry > 0 })
      .then((next) => {
        if (!cancelled) setTree(next);
      })
      .catch((err) => {
        if (!cancelled) setTreeError(messageOf(err, "Could not load the files"));
      });
    return () => {
      cancelled = true;
    };
  }, [repo.id, ref, retry]);

  const entry = useMemo(
    () => tree?.entries.find((row) => row.path === path && row.type === "file"),
    [tree, path],
  );
  const readme = useMemo(
    () => tree?.entries.find((row) => row.type === "file" && /^readme(\.\w+)?$/i.test(row.path)),
    [tree],
  );
  // With nothing picked, show the README the way a forge does.
  const shown = path || readme?.path || "";
  const at = tree?.ref ?? ref;
  const size = entry?.size ?? (path ? undefined : readme?.size);
  const tooBig = (size ?? 0) > MAX_FILE_BYTES;

  useEffect(() => {
    setRange(null);
    setFile(null);
    setFileError(null);
    if (!tree || !shown || tooBig) return;
    let cancelled = false;
    void api
      .repoFile(repo.id, shown, tree.ref)
      .then((next) => {
        if (!cancelled) setFile(next);
      })
      .catch((err) => {
        if (!cancelled) setFileError(messageOf(err, "Could not load the file"));
      });
    return () => {
      cancelled = true;
    };
  }, [repo.id, tree, shown, tooBig]);

  const nodes = useMemo(
    () =>
      buildWorkspaceTree(
        (tree?.entries ?? []).map((row) => ({
          name: row.path.split("/").pop() ?? row.path,
          path: row.path,
          type: row.type,
        })),
      ),
    [tree],
  );
  const rows = useMemo(
    () => flattenVisibleWorkspaceRows(filterWorkspaceTree(nodes, words), opened, Boolean(words)),
    [nodes, words, opened],
  );

  function open(next: string) {
    setCodePlace(repo.id, { path: next });
    setOpened((now) => new Set([...now, ...parentsOf(next)]));
    setView((now) => (now === "history" ? "preview" : now));
  }

  function toggle(dir: string) {
    setOpened((now) => {
      const next = new Set(now);
      if (!next.delete(dir)) next.add(dir);
      return next;
    });
  }

  const markdown = /\.(md|mdx|markdown)$/i.test(shown);
  const webUrl = shown ? repoFileUrl(repo, at, shown, range ?? undefined) : undefined;
  const files = tree?.entries.filter((row) => row.type === "file").length ?? 0;
  const branchNames = [...new Set([at, ...branches].filter(Boolean))];

  return (
    <SplitPane
      storageKey="locus.codeTreeWidth"
      label="Resize file tree"
      className="cb-code-split"
      list={
        <>
          <div className="pr-inbox-head">
            <div className="cb-search-row">
              <Select
                className="cb-branch"
                compact
                ariaLabel="Branch"
                value={at}
                options={branchNames.map((name) => ({ value: name, label: name }))}
                onChange={(next) => setCodePlace(repo.id, { ref: next })}
              />
              <button
                type="button"
                className="btn icon ghost"
                title="Load the files again"
                aria-label="Load the files again"
                onClick={() => setRetry((n) => n + 1)}
              >
                <IconRefresh />
              </button>
            </div>
            <SearchField
              wrapClassName="cb-search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                const first = rows.find((row) => row.type === "file");
                if (first) open(first.path);
              }}
              placeholder="Go to file"
              aria-label="Go to file"
            />
          </div>
          {treeError ? (
            <ErrorBanner error={treeError} onRetry={() => setRetry((n) => n + 1)} />
          ) : !tree ? (
            <div className="pr-skeleton-list">
              <Skeleton lines={8} label="Loading files" />
            </div>
          ) : !rows.length ? (
            <EmptyHint title={words ? "No matching files" : "This branch has no files"} />
          ) : (
            <ul className="cb-tree" aria-label="Files">
              {rows.slice(0, MAX_TREE_ROWS).map((row) => (
                <li key={row.path}>
                  <button
                    type="button"
                    className={`workspace-tree-row ${row.type === "dir" ? "dir" : ""} ${shown === row.path ? "on" : ""}`}
                    style={{ paddingLeft: 10 + row.depth * 12 }}
                    title={row.path}
                    aria-expanded={
                      row.type === "dir" ? Boolean(words) || opened.has(row.path) : undefined
                    }
                    aria-current={shown === row.path || undefined}
                    onClick={() => (row.type === "dir" ? toggle(row.path) : open(row.path))}
                  >
                    {row.type === "dir" ? (
                      <IconChevron expanded={Boolean(words) || opened.has(row.path)} />
                    ) : (
                      <span className="cb-tree-gap" aria-hidden />
                    )}
                    <span className="patch-path">{row.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {tree ? (
            <p className="cb-tree-foot">
              {rows.length > MAX_TREE_ROWS || (words && rows.length >= WORKSPACE_FILTER_MAX_NODES)
                ? "More files match. Type more to narrow."
                : tree.truncated
                  ? `The first ${files.toLocaleString()} files. ${forgeLabel(repo.checkout.forge)} has more.`
                  : `${files.toLocaleString()} files`}
            </p>
          ) : null}
        </>
      }
    >
      {!shown ? (
        tree ? (
          <RepoHistory repo={repo} refName={at} title={`Recent commits on ${at}`} />
        ) : null
      ) : (
        <div className="cb-file">
          <div className="cb-file-head">
            <h3 title={shown}>
              {shown.includes("/") ? (
                <span className="cb-file-dir">{shown.slice(0, shown.lastIndexOf("/") + 1)}</span>
              ) : null}
              {shown.slice(shown.lastIndexOf("/") + 1)}
            </h3>
            <div className="review-events" role="group" aria-label="File view">
              {(markdown
                ? (["preview", "source", "history"] as const)
                : (["source", "history"] as const)
              ).map((id) => {
                const on = view === id || (!markdown && id === "source" && view === "preview");
                return (
                  <button
                    key={id}
                    type="button"
                    className={on ? "active" : ""}
                    aria-pressed={on}
                    onClick={() => setView(id)}
                  >
                    {id === "preview" ? "Preview" : id === "source" ? "Source" : "History"}
                  </button>
                );
              })}
            </div>
            <div className="row-actions">
              <button
                type="button"
                className="btn small"
                onClick={() =>
                  dispatch({
                    type: "new",
                    open: true,
                    repoId: repo.id,
                    repoUrl: repo.checkout.url,
                    repoRef: at,
                    prompt: `In \`${shown}\`${range ? `, ${rangeLabel(range)}` : ""}: `,
                  })
                }
              >
                {range ? `Ask an agent about ${rangeLabel(range)}` : "Ask an agent"}
              </button>
              <OverflowMenu
                label={<IconMore />}
                title="File actions"
                toggleClassName="btn icon ghost"
                align="right"
              >
                <MenuItem
                  disabled={actions.busy}
                  onClick={() => void actions.openInIde({ path: shown, line: range?.from })}
                >
                  Open in IDE
                </MenuItem>
                <MenuItem onClick={() => void copy(shown, "the path")}>Copy path</MenuItem>
                {file?.text != null ? (
                  <MenuItem
                    onClick={() =>
                      void copy(
                        range
                          ? file
                              .text!.split("\n")
                              .slice(range.from - 1, range.to)
                              .join("\n")
                          : file.text!,
                        range ? rangeLabel(range) : "the file",
                      )
                    }
                  >
                    {range ? `Copy ${rangeLabel(range)}` : "Copy contents"}
                  </MenuItem>
                ) : null}
                {webUrl ? (
                  <MenuItem onClick={() => void copy(webUrl, "the link")}>Copy link</MenuItem>
                ) : null}
                {webUrl ? (
                  <MenuItem onClick={() => window.open(webUrl, "_blank", "noopener")}>
                    Open on {forgeLabel(repo.checkout.forge)}
                  </MenuItem>
                ) : null}
              </OverflowMenu>
            </div>
          </div>
          {actions.error ? <ErrorBanner error={actions.error} /> : null}
          {view === "history" ? (
            <RepoHistory repo={repo} refName={at} path={shown} />
          ) : fileError ? (
            <ErrorBanner error={fileError} onRetry={() => setRetry((n) => n + 1)} />
          ) : tooBig || file?.reason ? (
            <EmptyHint
              title={
                tooBig
                  ? "This file is too large to show here."
                  : file?.reason === "binary"
                    ? "This file is not text."
                    : `This file is not on ${at}.`
              }
              action={
                webUrl && file?.reason !== "missing" ? (
                  <a className="btn small" href={webUrl} target="_blank" rel="noreferrer">
                    Open on {forgeLabel(repo.checkout.forge)}
                  </a>
                ) : null
              }
            />
          ) : file?.text == null ? (
            <Skeleton lines={8} label="Loading file" />
          ) : markdown && view === "preview" ? (
            <div className="cb-md">
              <Markdown text={repoMarkdown(file.text, repo, at, shown)} />
            </div>
          ) : (
            <CodeView path={shown} text={file.text} range={range} onRange={setRange} />
          )}
        </div>
      )}
    </SplitPane>
  );
}

/** The latest commits on a branch, or the ones that touched one file. */
export function RepoHistory(props: {
  repo: LinkedRepo;
  refName?: string;
  path?: string;
  title?: string;
  max?: number;
}) {
  const { repo, refName, path, max = 30 } = props;
  const [commits, setCommits] = useState<PullCommit[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setCommits(null);
    setError(null);
    void api
      .repoCommits(repo.id, { ref: refName, path, max })
      .then((rows) => {
        if (!cancelled) setCommits(rows);
      })
      .catch((err) => {
        if (!cancelled) setError(messageOf(err, "Could not load commits"));
      });
    return () => {
      cancelled = true;
    };
  }, [repo.id, refName, path, max]);

  return (
    <section className="cb-section">
      {props.title ? (
        <header>
          <h3>{props.title}</h3>
        </header>
      ) : null}
      {error ? (
        <ErrorBanner error={error} />
      ) : !commits ? (
        <Skeleton lines={4} label="Loading commits" />
      ) : !commits.length ? (
        <p className="hint">No commits.</p>
      ) : (
        <ul className="cb-rows commit-list">
          {commits.map((row) => (
            <li key={row.sha} className="commit-row">
              <span className="cb-row-main">
                <strong title={row.message}>{row.message.split("\n")[0]}</strong>
                <span className="meta">
                  {row.author ?? "unknown"}
                  {row.createdAt ? ` · ${formatAgo(row.createdAt)}` : ""}
                </span>
              </span>
              <a href={repoCommitUrl(repo, row.sha)} target="_blank" rel="noreferrer">
                <code>{row.sha.slice(0, 8)}</code>
              </a>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
