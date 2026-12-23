import { useEffect, useMemo, useState } from "react";
import {
  brainClaimsForRepo,
  forgeRateLimitResetMinutes,
  isOpenInboxPull,
  type LinkedRepo,
  type PullRequestRef,
  type RepoAbout,
} from "@locus/shared";
import { BusyButton } from "@/components/layout/Skeleton";
import { api } from "@/lib/api";
import type { RepoTab } from "@/lib/codebaseNav";
import { forgeUser, pullNeed, sortPullsByNeed } from "@/lib/pullInbox";
import { repoMarkdown } from "@/lib/repoMarkdown";
import { formatAgo } from "@/lib/timeAgo";
import { openSettings, useStore } from "@/state/store";
import { blockedText, fetchProblem, Markdown, plural } from "./codebaseShared";
import { PullRow } from "./PullRow";
import { RepoHistory } from "./RepoCode";
import { useIssueList, type CachedList } from "./useCodebaseData";

function aboutHasContent(about: RepoAbout): boolean {
  return Boolean(
    about.description || about.license || about.language || typeof about.stars === "number",
  );
}

export function RepoOverview(props: {
  repo: LinkedRepo;
  pulls: CachedList<PullRequestRef>;
  agents: number;
  jobs: number;
  onTab: (tab: RepoTab) => void;
  onPull: (number: number) => void;
}) {
  const { repo, pulls, onTab } = props;
  const { state, dispatch } = useStore();
  const [about, setAbout] = useState<RepoAbout | null>(null);
  const [brainBusy, setBrainBusy] = useState(false);
  const [brainNote, setBrainNote] = useState<string | null>(null);

  // Best effort: a failure just leaves the card out.
  useEffect(() => {
    let cancelled = false;
    void api
      .repoAbout(repo.id)
      .then((next) => {
        if (!cancelled) setAbout(next);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [repo.id]);

  const me = forgeUser(repo, state.config?.forges);
  const inbox = useMemo(
    () =>
      sortPullsByNeed(
        pulls.rows.filter(isOpenInboxPull).map((row) => ({ row, need: pullNeed(row, me) })),
      ).map((item) => item.row),
    [pulls.rows, me],
  );
  const problem = fetchProblem(pulls.error);
  const resetMinutes = forgeRateLimitResetMinutes(pulls.error);
  const blockedNote =
    problem === "needs_token"
      ? "Needs a token"
      : problem === "rate_limited"
        ? resetMinutes != null
          ? `Rate limited · resets in ${resetMinutes} min`
          : "Rate limited"
        : problem
          ? "Couldn't load"
          : null;
  const openPulls = repo.openPullCount ?? (pulls.ready ? inbox.length : undefined);
  // Wait for the pull requests: when those are refused, this would be too.
  const issues = useIssueList(pulls.ready && !pulls.error ? repo.id : undefined, "open", 0);
  const openIssues = repo.openIssueCount ?? (issues.ready ? issues.rows.length : undefined);
  const issuesNote = problem === "error" ? null : blockedNote;

  const brain = brainClaimsForRepo(state.brain, repo.checkout.url);
  const brainHint =
    brainNote ||
    (brain.nodeCount === 0 && brain.memoryCount === 0
      ? state.brain?.empty
        ? "No claims yet. Index a Host checkout of this remote into the shared brain."
        : `No claims for this remote yet${
            state.brain?.nodeCount ? ` · shared brain has ${state.brain.nodeCount} claims` : ""
          }.`
      : `${brain.nodeCount} claims for this remote · ${brain.memoryCount} memories${
          state.brain && state.brain.nodeCount !== brain.nodeCount
            ? ` · shared brain ${state.brain.nodeCount}`
            : ""
        }`);

  async function indexBrain() {
    setBrainBusy(true);
    try {
      const next = await api.brainBuild({ repo: repo.checkout.url });
      dispatch({ type: "brain", brain: next });
      setBrainNote(next.output ?? "Indexed into brain.");
    } catch (err) {
      setBrainNote(err instanceof Error ? err.message : "Brain build failed");
    } finally {
      setBrainBusy(false);
    }
  }

  const stat = (
    label: string,
    value: number | string | undefined,
    onClick: () => void,
    note?: string | null,
  ) => (
    <button type="button" className="repo-stat" onClick={onClick}>
      <strong>{value ?? "—"}</strong>
      <span>{label}</span>
      {value === undefined && note ? <em className="repo-stat-note">{note}</em> : null}
    </button>
  );

  return (
    <div className="codebase-body">
      <div className="repo-stats">
        {stat("Open PRs", openPulls, () => onTab("pulls"), blockedNote)}
        {stat("Open issues", openIssues, () => onTab("issues"), issuesNote)}
        {stat("Agents", props.agents, () => onTab("agents"))}
        {stat("Jobs", props.jobs, () => onTab("agents"))}
        {stat("Brain claims", brain.nodeCount || "—", () =>
          dispatch({ type: "section", section: "brain" }),
        )}
      </div>
      <div className="cb-overview">
        <div className="cb-overview-main">
          <section className="cb-section">
            <header>
              <h3>Review inbox</h3>
              {pulls.ready ? <span className="hint">{plural(inbox.length, "item")}</span> : null}
            </header>
            {problem && !inbox.length ? (
              <div className="pr-inbox-blocked" data-testid="pr-inbox-blocked">
                <p className="hint">{blockedText("pull requests", problem)}</p>
                {problem !== "error" ? (
                  <button
                    type="button"
                    className="btn small"
                    onClick={() => openSettings(dispatch, "git")}
                  >
                    Add a token
                  </button>
                ) : null}
              </div>
            ) : pulls.loading ? (
              <p className="hint">Loading pull requests…</p>
            ) : inbox.length === 0 ? (
              <p className="hint">No open pull requests.</p>
            ) : (
              <ul className="cb-rows">
                {inbox.map((row) => (
                  <PullRow
                    key={row.number}
                    row={row}
                    me={me}
                    onOpen={() => props.onPull(row.number)}
                  />
                ))}
              </ul>
            )}
          </section>
          {about?.readme ? (
            <section className="cb-section">
              <header>
                <h3>README</h3>
                <button type="button" className="linkish" onClick={() => onTab("code")}>
                  Browse the code
                </button>
              </header>
              <div className="cb-md cb-readme">
                <Markdown
                  text={repoMarkdown(about.readme, repo, repo.checkout.ref || "HEAD", "README.md")}
                />
              </div>
            </section>
          ) : null}
        </div>
        <aside className="cb-overview-side">
          {about && aboutHasContent(about) ? (
            <section className="cb-section" data-testid="repo-about">
              <header>
                <h3>About</h3>
                {about.homepage ? (
                  <a href={about.homepage} target="_blank" rel="noreferrer">
                    Website
                  </a>
                ) : null}
              </header>
              {about.description ? <p>{about.description}</p> : null}
              <p className="hint">
                {[
                  about.license ? `${about.license} license` : null,
                  about.language ?? null,
                  about.stars ? `★ ${about.stars.toLocaleString()}` : null,
                  about.forks ? plural(about.forks, "fork") : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
              {about.goodFirstIssues ? (
                <button type="button" className="linkish" onClick={() => onTab("issues")}>
                  {plural(about.goodFirstIssues, "good first issue")}
                </button>
              ) : null}
              {about.topics?.length ? (
                <p className="cb-labels">
                  {about.topics.map((topic) => (
                    <span key={topic} className="chip">
                      {topic}
                    </span>
                  ))}
                </p>
              ) : null}
            </section>
          ) : null}
          <RepoHistory repo={repo} title="Latest commits" max={5} />
          <section className="cb-section">
            <header>
              <h3>Brain</h3>
              <BusyButton
                className="btn small"
                busy={brainBusy}
                busyLabel="Building…"
                onClick={() => void indexBrain()}
              >
                Index into brain
              </BusyButton>
            </header>
            <p className="hint">{brainHint}</p>
          </section>
          <section className="cb-section">
            <header>
              <h3>Remote</h3>
            </header>
            <dl className="cb-facts">
              <dt>Origin</dt>
              <dd className="repo-url" title={repo.checkout.url}>
                {repo.checkout.url}
              </dd>
              <dt>Default branch</dt>
              <dd className={repo.checkout.ref ? undefined : "hint"}>
                {repo.checkout.ref || "Not fetched yet"}
              </dd>
              <dt>Last fetch</dt>
              <dd>{formatAgo(repo.lastFetchAt)}</dd>
            </dl>
          </section>
        </aside>
      </div>
    </div>
  );
}
