import { useEffect, useMemo, useState } from "react";
import {
  forgeHasToken,
  forgeLabel,
  forgeShort,
  isOpenInboxPull,
  type LinkedRepo,
  type PullRequestRef,
} from "@locus/shared";
import { IconPlus, IconRefresh } from "@/components/layout/Icons";
import { BusyButton, Skeleton } from "@/components/layout/Skeleton";
import { api } from "@/lib/api";
import { setRepoTab, showLinkRepo } from "@/lib/codebaseNav";
import { forgeUser, pullNeed, sortPullsByNeed, type PullNeed } from "@/lib/pullInbox";
import { peekPullList } from "@/lib/pullCache";
import { formatAgo } from "@/lib/timeAgo";
import { useStore } from "@/state/store";
import { plural } from "./codebaseShared";
import { PullRow } from "./PullRow";

type Entry = { rows?: PullRequestRef[]; error?: string };
type Item = { repo: LinkedRepo; row: PullRequestRef; need: PullNeed; me?: string };

const AT_ONCE = 4;
/** Rows shown per group before "Show all". */
const GROUP_LIMIT = 6;

const GROUPS: Array<{ id: string; title: string; has: (item: Item) => boolean }> = [
  { id: "review", title: "Needs your review", has: (item) => item.need === "review" },
  { id: "ready", title: "Ready to merge", has: (item) => item.need === "ready" },
  {
    id: "attention",
    title: "Needs work",
    has: (item) => item.need === "failing" || item.need === "changes",
  },
  {
    id: "open",
    title: "Open and waiting",
    has: (item) => item.need === "waiting" || item.need === "draft",
  },
];

/** Every linked repo: the pull requests that want something, then the repos themselves. */
export function RepoHome() {
  const { state, dispatch } = useStore();
  const { repos } = state;
  const forges = state.config?.forges;
  const [lists, setLists] = useState<Record<string, Entry>>({});
  const [loading, setLoading] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [allOf, setAllOf] = useState<string | null>(null);

  // Reads without a token come out of a small hourly allowance, so those repos wait for a click.
  const readable = useMemo(
    () =>
      repos.filter((repo) =>
        (forges ?? []).some((row) => row.kind === repo.checkout.forge && forgeHasToken(row)),
      ),
    [repos, forges],
  );
  const readKey = readable.map((repo) => repo.id).join();

  useEffect(() => {
    let cancelled = false;
    const cached: Record<string, Entry> = {};
    for (const repo of repos) {
      const hit = peekPullList(repo.id, "open");
      if (hit) cached[repo.id] = { rows: hit.rows };
    }
    setLists((now) => ({ ...now, ...cached }));
    const queue = [...readable];
    setLoading(queue.length > 0);
    const work = async () => {
      for (let repo = queue.shift(); repo && !cancelled; repo = queue.shift()) {
        const { id } = repo;
        const entry: Entry = await api.repoPulls(id, "open", { fresh: refresh > 0 }).then(
          (rows) => ({ rows }),
          (err: unknown) => ({
            error: err instanceof Error ? err.message : "Could not load pull requests",
          }),
        );
        if (!cancelled) setLists((now) => ({ ...now, [id]: { ...now[id], ...entry } }));
      }
    };
    void Promise.all(Array.from({ length: AT_ONCE }, work)).then(() => {
      if (!cancelled) setLoading(false);
    });
    return () => {
      cancelled = true;
    };
    // The key stands for the repos to read. Their own fields change with every fetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readKey, refresh]);

  const items: Item[] = sortPullsByNeed(
    repos.flatMap((repo) => {
      const me = forgeUser(repo, forges);
      return (lists[repo.id]?.rows ?? [])
        .filter(isOpenInboxPull)
        .map((row) => ({ repo, row, need: pullNeed(row, me), me }));
    }),
  );
  const failed = repos.filter((repo) => lists[repo.id]?.error);
  const unread = repos.filter((repo) => !lists[repo.id] && !readable.includes(repo));

  function openPull(item: Item) {
    dispatch({ type: "selectRepo", id: item.repo.id });
    dispatch({ type: "selectPull", number: item.row.number });
  }

  return (
    <div className="codebase-body cb-home">
      <header className="cb-home-head">
        <p>
          {items.length
            ? `${plural(items.length, "open pull request")} in ${plural(repos.length, "repo")}`
            : plural(repos.length, "linked repo")}
        </p>
        <div className="row-actions">
          <BusyButton
            className="btn small"
            busy={loading}
            busyLabel="Checking…"
            disabled={!readable.length}
            onClick={() => setRefresh((n) => n + 1)}
          >
            <IconRefresh /> Refresh
          </BusyButton>
          <button type="button" className="btn small primary" onClick={() => showLinkRepo(true)}>
            <IconPlus /> Link repo
          </button>
        </div>
      </header>
      {GROUPS.map((group) => {
        const rows = items.filter(group.has);
        if (!rows.length) return null;
        const shown = allOf === group.id ? rows : rows.slice(0, GROUP_LIMIT);
        return (
          <section key={group.id} className="cb-section" data-testid={`home-${group.id}`}>
            <header>
              <h3>
                {group.title} <span className="tab-count">{rows.length}</span>
              </h3>
              {rows.length > GROUP_LIMIT ? (
                <button
                  type="button"
                  className="linkish"
                  onClick={() => setAllOf(allOf === group.id ? null : group.id)}
                >
                  {allOf === group.id ? "Show fewer" : `Show all ${rows.length}`}
                </button>
              ) : null}
            </header>
            <ul className="cb-rows">
              {shown.map((item) => (
                <PullRow
                  key={`${item.repo.id}:${item.row.number}`}
                  row={item.row}
                  me={item.me}
                  repoName={item.repo.name}
                  onOpen={() => openPull(item)}
                />
              ))}
            </ul>
          </section>
        );
      })}
      {!items.length && loading ? <Skeleton lines={5} label="Loading pull requests" /> : null}
      {!items.length && !loading && readable.length > failed.length ? (
        <p className="hint">No open pull requests.</p>
      ) : null}
      {failed.length ? (
        <p className="hint">
          Could not check {failed.map((repo) => repo.name).join(", ")}. Open the repo to see why.
        </p>
      ) : null}
      <section className="cb-section">
        <header>
          <h3>Repositories</h3>
        </header>
        <ul className="cb-rows">
          {repos.map((repo) => {
            const agents = state.sessions.filter(
              (row) => row.repoId === repo.id && !row.archived,
            ).length;
            const open = lists[repo.id]?.rows?.filter(isOpenInboxPull).length ?? repo.openPullCount;
            return (
              <li key={repo.id} className="cb-repo-row">
                <button
                  type="button"
                  className="cb-repo-open"
                  onClick={() => dispatch({ type: "selectRepo", id: repo.id })}
                >
                  <span className={`forge-glyph ${repo.checkout.forge}`} aria-hidden>
                    {forgeShort(repo.checkout.forge)}
                  </span>
                  <span className="cb-row-main">
                    <strong>{repo.name}</strong>
                    <span className="meta">
                      {[
                        forgeLabel(repo.checkout.forge),
                        repo.checkout.ref,
                        repo.lastFetchAt
                          ? `fetched ${formatAgo(repo.lastFetchAt)}`
                          : "not fetched yet",
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </span>
                </button>
                {(
                  [
                    ["pulls", open, "PR"],
                    ["issues", repo.openIssueCount, "issue"],
                    ["agents", agents, "agent"],
                  ] as const
                ).map(([tab, count, word]) => (
                  <button
                    key={tab}
                    type="button"
                    className="cb-repo-count"
                    disabled={!count}
                    onClick={() => {
                      setRepoTab(repo.id, tab);
                      dispatch({ type: "selectRepo", id: repo.id });
                    }}
                  >
                    {typeof count === "number" ? plural(count, word) : "—"}
                  </button>
                ))}
              </li>
            );
          })}
        </ul>
        {unread.length ? (
          <p className="hint">
            {plural(unread.length, "repo")} without a token: pull requests load when you open the
            repo.
          </p>
        ) : null}
      </section>
    </div>
  );
}
