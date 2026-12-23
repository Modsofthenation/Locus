import { useDeferredValue, useEffect, useMemo, useState } from "react";
import {
  isDraftPull,
  isOpenInboxPull,
  parsePullListState,
  type LinkedRepo,
  type PullListState,
  type PullRequestRef,
} from "@locus/shared";
import { EmptyHint } from "@/components/layout/EmptyHero";
import { SearchField } from "@/components/layout/SearchField";
import { Select } from "@/components/layout/Select";
import { filterPulls, forgeUser, type PullFilter } from "@/lib/pullInbox";
import { useStore } from "@/state/store";
import {
  blockedText,
  ErrorBanner,
  fetchProblem,
  PullDetailSkeleton,
  PullListSkeleton,
  SplitPane,
  useEscape,
} from "./codebaseShared";
import { PullDetail } from "./PullDetail";
import { PullSignals, PullSummaryCell } from "./PullRow";
import { usePullDetail, type CachedList } from "./useCodebaseData";
import type { RepoActions } from "./useRepoActions";

const EMPTY_TITLE: Record<PullListState, string> = {
  open: "No open pull requests",
  draft: "No draft pull requests",
  all: "No pull requests",
};

export function PullInbox(props: {
  repo: LinkedRepo;
  list: CachedList<PullRequestRef>;
  listState: PullListState;
  onListState: (state: PullListState) => void;
  actions: RepoActions;
  focused: boolean;
  onFocus: (focused: boolean) => void;
}) {
  const { repo, list, listState, actions, focused, onFocus } = props;
  const { state, dispatch } = useStore();
  const number = state.selectedPullNumber;
  const detail = usePullDetail(repo.id, number);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<PullFilter>("any");
  const words = useDeferredValue(query);
  const me = forgeUser(repo, state.config?.forges);
  const rows = useMemo(
    () => filterPulls(list.rows, { query: words, filter, me }),
    [list.rows, words, filter, me],
  );
  useEscape(focused, () => onFocus(false));

  // Open the first one, but leave a pull that was opened from elsewhere alone.
  useEffect(() => {
    if (!number && list.rows[0]) dispatch({ type: "selectPull", number: list.rows[0].number });
  }, [list.rows, number, dispatch]);

  const problem = fetchProblem(list.error);
  const blocked = problem ? blockedText("pull requests", problem) : undefined;
  const open = list.rows.filter(isOpenInboxPull).length;
  const drafts = list.rows.filter(isDraftPull).length;
  const filtering = filter !== "any" || Boolean(query.trim());

  return (
    <SplitPane
      storageKey="locus.prInboxListWidth"
      label="Resize pull request list"
      focused={focused}
      list={
        <>
          <div className="pr-inbox-head">
            <SearchField
              wrapClassName="cb-search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search pull requests"
              aria-label="Search pull requests"
            />
            <div className="cb-filters">
              <Select
                className="pr-inbox-filter"
                compact
                ariaLabel="Pull request filter"
                value={listState}
                options={[
                  { value: "open", label: "Open" },
                  { value: "draft", label: "Draft" },
                  { value: "all", label: "All" },
                ]}
                onChange={(value) => props.onListState(parsePullListState(value))}
              />
              <Select<PullFilter>
                compact
                ariaLabel="Needs"
                value={filter}
                options={[
                  { value: "any", label: "Anything" },
                  ...(me
                    ? ([
                        { value: "review", label: "Needs your review" },
                        { value: "mine", label: "Yours" },
                      ] as const)
                    : []),
                  { value: "failing", label: "Checks failing" },
                  { value: "ready", label: "Ready to merge" },
                ]}
                onChange={setFilter}
              />
              <span className="hint">
                {filtering
                  ? `${rows.length} of ${list.rows.length}`
                  : `${open} open${drafts ? ` · ${drafts} draft` : ""}`}
              </span>
            </div>
          </div>
          {blocked && !list.rows.length ? (
            <EmptyHint title={blocked} testId="pr-list-blocked" />
          ) : list.loading ? (
            <PullListSkeleton />
          ) : !list.rows.length ? (
            <EmptyHint title={EMPTY_TITLE[listState]} />
          ) : !rows.length ? (
            <EmptyHint
              title="No matching pull requests"
              action={
                <button
                  type="button"
                  className="btn small"
                  onClick={() => {
                    setQuery("");
                    setFilter("any");
                  }}
                >
                  Clear filters
                </button>
              }
            />
          ) : (
            rows.map((row) => (
              <button
                key={row.number}
                type="button"
                className={`pr-inbox-item ${number === row.number ? "active" : ""}`}
                aria-current={number === row.number || undefined}
                title={row.headRef && row.baseRef ? `${row.headRef} → ${row.baseRef}` : undefined}
                onClick={() => dispatch({ type: "selectPull", number: row.number })}
              >
                <PullSummaryCell row={row} note={<PullSignals row={row} me={me} />} />
              </button>
            ))
          )}
        </>
      }
    >
      {detail.pull ? (
        <PullDetail
          key={`${repo.id}:${detail.pull.number}`}
          repo={repo}
          pull={detail.pull}
          actions={actions}
          focused={focused}
          onFocus={onFocus}
          onChanged={() => void list.reload()}
        />
      ) : detail.error ? (
        <ErrorBanner error={detail.error} onRetry={detail.reload} />
      ) : number ? (
        <PullDetailSkeleton />
      ) : !list.rows.length && !list.loading && !blocked ? (
        <EmptyHint
          title={
            listState === "all"
              ? "This repo has no pull requests yet."
              : "Merged and closed pull requests are under All."
          }
          action={
            listState === "all" ? null : (
              <button type="button" className="btn small" onClick={() => props.onListState("all")}>
                Show all pull requests
              </button>
            )
          }
          testId="pr-detail-empty"
        />
      ) : (
        <EmptyHint title="Select a pull request." />
      )}
    </SplitPane>
  );
}
