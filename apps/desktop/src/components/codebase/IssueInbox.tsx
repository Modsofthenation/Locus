import { useDeferredValue, useEffect, useMemo, useState } from "react";
import {
  forgeLabel,
  parseIssueListState,
  type IssueDetail as IssueDetailModel,
  type IssueListState,
  type IssueRef,
  type LinkedRepo,
} from "@locus/shared";
import { EmptyHint } from "@/components/layout/EmptyHero";
import { IconCompress, IconExpand, IconMore, IconPlus } from "@/components/layout/Icons";
import { MenuItem, MenuSep, OverflowMenu } from "@/components/layout/OverflowMenu";
import { SearchField } from "@/components/layout/SearchField";
import { Select } from "@/components/layout/Select";
import { Tooltip } from "@/components/layout/Tooltip";
import { api } from "@/lib/api";
import { useKeptText } from "@/lib/codebaseNav";
import { filterIssues, issueLabels } from "@/lib/pullInbox";
import { formatAgo } from "@/lib/timeAgo";
import { useStore } from "@/state/store";
import {
  blockedText,
  ErrorBanner,
  fetchProblem,
  Markdown,
  PullDetailSkeleton,
  PullListSkeleton,
  SplitPane,
  useEscape,
} from "./codebaseShared";
import { Composer } from "./PullThread";
import { formatUpdatedPhrase } from "./PullRow";
import { useIssueDetail, useIssueList } from "./useCodebaseData";
import type { RepoActions } from "./useRepoActions";

const ANY_LABEL = "";
const EMPTY_TITLE: Record<IssueListState, string> = {
  open: "No open issues",
  closed: "No closed issues",
  all: "No issues",
};
const EMPTY_LEAD: Record<IssueListState, string> = {
  open: "Closed issues are under All.",
  closed: "Open issues are under All.",
  all: "This repo has no issues yet.",
};

export function IssueInbox(props: {
  repo: LinkedRepo;
  actions: RepoActions;
  retry: number;
  focused: boolean;
  onFocus: (focused: boolean) => void;
}) {
  const { repo, actions, focused, onFocus } = props;
  const { state, dispatch } = useStore();
  const [listState, setListState] = useState<IssueListState>("open");
  const list = useIssueList(repo.id, listState, props.retry);
  const number = state.selectedIssueNumber;
  const detail = useIssueDetail(repo.id, number);
  const [query, setQuery] = useState("");
  const [label, setLabel] = useState(ANY_LABEL);
  const [creating, setCreating] = useState(false);
  const words = useDeferredValue(query);
  const labels = useMemo(() => issueLabels(list.rows), [list.rows]);
  const rows = useMemo(
    () => filterIssues(list.rows, { query: words, label: labels.includes(label) ? label : "" }),
    [list.rows, words, label, labels],
  );
  useEscape(focused, () => onFocus(false));

  useEffect(() => {
    if (!number && list.rows[0]) dispatch({ type: "selectIssue", number: list.rows[0].number });
  }, [list.rows, number, dispatch]);

  const problem = fetchProblem(list.error);
  const blocked = problem ? blockedText("issues", problem) : undefined;
  const open = list.rows.filter((row) => row.state === "open").length;
  const filtering = Boolean(query.trim() || label);

  return (
    <SplitPane
      storageKey="locus.issueInboxListWidth"
      label="Resize issue list"
      className="issue-inbox-split"
      focused={focused}
      list={
        <>
          <div className="pr-inbox-head">
            <div className="cb-search-row">
              <SearchField
                wrapClassName="cb-search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search issues"
                aria-label="Search issues"
              />
              <button type="button" className="btn small" onClick={() => setCreating(true)}>
                <IconPlus /> New issue
              </button>
            </div>
            <div className="cb-filters">
              <Select
                className="pr-inbox-filter"
                compact
                ariaLabel="Issue filter"
                value={listState}
                options={[
                  { value: "open", label: "Open" },
                  { value: "closed", label: "Closed" },
                  { value: "all", label: "All" },
                ]}
                onChange={(value) => setListState(parseIssueListState(value))}
              />
              {labels.length ? (
                <Select
                  compact
                  ariaLabel="Label"
                  value={labels.includes(label) ? label : ANY_LABEL}
                  options={[
                    { value: ANY_LABEL, label: "Any label" },
                    ...labels.map((value) => ({ value, label: value })),
                  ]}
                  onChange={setLabel}
                />
              ) : null}
              <span className="hint">
                {filtering ? `${rows.length} of ${list.rows.length}` : `${open} open`}
              </span>
            </div>
          </div>
          {blocked && !list.rows.length ? (
            <EmptyHint title={blocked} testId="issue-list-blocked" />
          ) : list.loading ? (
            <PullListSkeleton label="Loading issues" />
          ) : !list.rows.length ? (
            <EmptyHint title={EMPTY_TITLE[listState]} />
          ) : !rows.length ? (
            <EmptyHint
              title="No matching issues"
              action={
                <button
                  type="button"
                  className="btn small"
                  onClick={() => {
                    setQuery("");
                    setLabel(ANY_LABEL);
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
                className={`pr-inbox-item ${number === row.number && !creating ? "active" : ""}`}
                aria-current={(number === row.number && !creating) || undefined}
                onClick={() => {
                  setCreating(false);
                  dispatch({ type: "selectIssue", number: row.number });
                }}
              >
                <IssueSummaryCell row={row} />
              </button>
            ))
          )}
        </>
      }
    >
      {creating ? (
        <NewIssue
          repo={repo}
          actions={actions}
          labels={labels}
          onCancel={() => setCreating(false)}
          onCreated={(issue) => {
            setCreating(false);
            dispatch({ type: "issue", issue });
            dispatch({ type: "selectIssue", number: issue.number });
            void list.reload();
          }}
        />
      ) : detail.issue ? (
        <IssueDetail
          key={`${repo.id}:${detail.issue.number}`}
          repo={repo}
          issue={detail.issue}
          actions={actions}
          focused={focused}
          onFocus={onFocus}
          onChanged={() => void list.reload()}
        />
      ) : detail.error ? (
        <ErrorBanner error={detail.error} onRetry={detail.reload} />
      ) : number ? (
        <PullDetailSkeleton label="Loading issue" />
      ) : !list.rows.length && !list.loading && !blocked ? (
        <EmptyHint
          title={EMPTY_LEAD[listState]}
          action={
            listState === "all" ? null : (
              <button type="button" className="btn small" onClick={() => setListState("all")}>
                Show all issues
              </button>
            )
          }
          testId="issue-detail-empty"
        />
      ) : (
        <EmptyHint title="Select an issue." />
      )}
    </SplitPane>
  );
}

export function IssueSummaryCell({ row }: { row: IssueRef }) {
  const updated = formatUpdatedPhrase(row.updatedAt);
  return (
    <span className="pr-summary is-issue">
      <span className="pr-summary-body">
        <span className="pr-summary-title">
          {row.state === "closed" ? <span className="pr-draft-badge closed">Closed</span> : null}
          <strong>{row.title}</strong>
        </span>
        <span className="pr-summary-sub">
          <span className="pr-summary-meta">
            {row.author ? <span className="pr-summary-author">{row.author}</span> : null}
            <span className="pr-id">#{row.number}</span>
            {updated ? <span>{updated}</span> : null}
          </span>
        </span>
        <Labels names={row.labels?.slice(0, 4)} />
      </span>
    </span>
  );
}

function Labels({ names }: { names?: string[] }) {
  if (!names?.length) return null;
  return (
    <span className="cb-labels">
      {names.map((name) => (
        <span key={name} className="chip">
          {name}
        </span>
      ))}
    </span>
  );
}

function NewIssue(props: {
  repo: LinkedRepo;
  actions: RepoActions;
  labels: string[];
  onCancel: () => void;
  onCreated: (issue: IssueDetailModel) => void;
}) {
  const { repo, actions } = props;
  const [title, setTitle] = useKeptText(`new-issue-title:${repo.id}`);
  const [body, setBody] = useKeptText(`new-issue-body:${repo.id}`);
  const [picked, setPicked] = useState<string[]>([]);
  return (
    <form
      className="cb-new-issue"
      onSubmit={(event) => {
        event.preventDefault();
        void actions.run("Could not create the issue", async () => {
          const issue = await api.createIssue(repo.id, {
            title: title.trim(),
            body: body.trim(),
            ...(picked.length ? { labels: picked } : {}),
          });
          setTitle(undefined);
          setBody(undefined);
          props.onCreated(issue);
        });
      }}
    >
      <h2>New issue in {repo.name}</h2>
      {actions.error ? <ErrorBanner error={actions.error} /> : null}
      <div className="field">
        <label htmlFor="cb-issue-title">Title</label>
        <input
          id="cb-issue-title"
          value={title}
          autoFocus
          onChange={(event) => setTitle(event.target.value)}
        />
      </div>
      <div className="field">
        <label htmlFor="cb-issue-body">Description</label>
        <textarea
          id="cb-issue-body"
          rows={10}
          value={body}
          placeholder="What happens, what should happen, and how to see it. Markdown works."
          onChange={(event) => setBody(event.target.value)}
        />
      </div>
      {props.labels.length ? (
        <div className="field">
          <label>Labels</label>
          <div className="review-events" role="group" aria-label="Labels">
            {props.labels.slice(0, 20).map((name) => {
              const on = picked.includes(name);
              return (
                <button
                  key={name}
                  type="button"
                  className={on ? "active" : ""}
                  aria-pressed={on}
                  onClick={() =>
                    setPicked(on ? picked.filter((row) => row !== name) : [...picked, name])
                  }
                >
                  {name}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
      <div className="row-actions">
        <button type="submit" className="btn primary" disabled={actions.busy || !title.trim()}>
          Create issue
        </button>
        <button type="button" className="btn ghost" onClick={props.onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function IssueDetail(props: {
  repo: LinkedRepo;
  issue: IssueDetailModel;
  actions: RepoActions;
  focused: boolean;
  onFocus: (focused: boolean) => void;
  onChanged: () => void;
}) {
  const { repo, issue, actions, focused } = props;
  const { dispatch } = useStore();
  const { busy } = actions;
  const [body, setBody] = useKeptText(`issue:${repo.id}:${issue.number}`);
  const closed = issue.state === "closed";

  const comment = () =>
    actions.run("Comment failed", async () => {
      const next = await api.commentIssue(repo.id, issue.number, { body: body.trim() });
      dispatch({ type: "issue", issue: next });
      setBody(undefined);
    });

  const toggleState = async () => {
    const done = await actions.run("Could not update the issue", async () => {
      const next = await api.setIssueState(repo.id, issue.number, closed ? "open" : "closed");
      dispatch({ type: "issue", issue: next });
    });
    if (done) props.onChanged();
  };

  return (
    <div className="pr-detail">
      <div className="pr-detail-head">
        <div className="pr-hero-main">
          <h2>
            {issue.title} <span className="pr-id">#{issue.number}</span>
          </h2>
          <p className="pr-branches">
            <span className={`pr-state-chip ${issue.state}`}>{issue.state}</span>
            {issue.author ? <span>{issue.author}</span> : null}
            <span className="hint">opened {formatAgo(issue.createdAt ?? issue.updatedAt)}</span>
            {issue.assignees?.length ? <span>Assigned to {issue.assignees.join(", ")}</span> : null}
            <Labels names={issue.labels} />
          </p>
        </div>
        <div className="row-actions">
          {closed ? null : (
            <button
              type="button"
              className="btn small primary"
              disabled={busy}
              onClick={() => void actions.startIssueFix(issue.number)}
            >
              Fix with agent
            </button>
          )}
          <Tooltip label={focused ? "Show list" : "Focus issue"}>
            <button
              type="button"
              className={`btn icon ghost ${focused ? "on" : ""}`}
              aria-pressed={focused}
              onClick={() => props.onFocus(!focused)}
            >
              {focused ? <IconCompress /> : <IconExpand />}
            </button>
          </Tooltip>
          <OverflowMenu
            label={<IconMore />}
            title="Issue actions"
            toggleClassName="btn icon ghost"
            align="right"
          >
            {!closed && actions.hostAllowed ? (
              <MenuItem
                disabled={busy}
                onClick={() => void actions.startIssueFix(issue.number, "host")}
              >
                Fix on Host
              </MenuItem>
            ) : null}
            <MenuItem onClick={() => window.open(issue.url, "_blank", "noopener")}>
              Open on {forgeLabel(issue.forge)}
            </MenuItem>
            <MenuSep />
            <MenuItem disabled={busy} onClick={() => void toggleState()}>
              {closed ? "Reopen issue" : "Close issue"}
            </MenuItem>
          </OverflowMenu>
        </div>
      </div>
      {actions.error ? <ErrorBanner error={actions.error} /> : null}
      <div className="cb-stack pr-thread">
        <section className="pr-card">
          {issue.body?.trim() ? (
            <Markdown text={issue.body} />
          ) : (
            <p className="hint">No description.</p>
          )}
        </section>
        <ul className="pr-comments">
          {issue.comments.map((row) => (
            <li key={row.id} className="pr-card">
              <p className="cb-comment-by">
                <strong>{row.author || "comment"}</strong>
                <span className="hint">{formatAgo(row.createdAt)}</span>
              </p>
              <Markdown text={row.body} />
            </li>
          ))}
        </ul>
        <section className="pr-composer">
          <h3>Comment</h3>
          <Composer
            label="Comment"
            placeholder="Leave a comment on this issue."
            value={body}
            onChange={setBody}
            busy={busy}
            submitLabel="Comment"
            onSubmit={() => void comment()}
          />
        </section>
      </div>
    </div>
  );
}
