import { useEffect, useMemo, useState } from "react";
import {
  findBoundAgent,
  forgeLabel,
  forgeRateLimitResetMinutes,
  type LinkedRepo,
  type PullListState,
} from "@locus/shared";
import { DockerDownCallout } from "@/components/layout/DockerDownCallout";
import { EmptyHint } from "@/components/layout/EmptyHero";
import { IconArrowUpRight, IconMore } from "@/components/layout/Icons";
import { MenuItem, MenuSep, OverflowMenu } from "@/components/layout/OverflowMenu";
import { BusyButton } from "@/components/layout/Skeleton";
import { api } from "@/lib/api";
import {
  REPO_TABS,
  setRepoTab,
  showLinkRepo,
  useCodebaseNav,
  type RepoTab,
} from "@/lib/codebaseNav";
import { repoWebUrl } from "@/lib/repoLinks";
import { useStore } from "@/state/store";
import { ArchitecturePane } from "./ArchitecturePane";
import "./codebase.css";
import { ErrorBanner, IdeOpenBanner } from "./codebaseShared";
import { IssueInbox } from "./IssueInbox";
import { LinkRepo } from "./LinkRepo";
import { PullInbox } from "./PullInbox";
import { RepoAgents } from "./RepoAgents";
import { RepoCode } from "./RepoCode";
import { RepoHome } from "./RepoHome";
import { RepoOverview } from "./RepoOverview";
import { RepoSettings } from "./RepoSettings";
import { usePullList } from "./useCodebaseData";
import { useRepoActions } from "./useRepoActions";

const TAB_LABEL: Record<RepoTab, string> = {
  overview: "Overview",
  code: "Code",
  pulls: "Pull requests",
  issues: "Issues",
  agents: "Agents",
  architecture: "Architecture",
  settings: "Settings",
};

export function CodebasePane() {
  const { state } = useStore();
  const { linking } = useCodebaseNav();
  const repo = state.repos.find((row) => row.id === state.selectedRepoId);

  // Opening a repo from anywhere leaves the link form.
  useEffect(() => {
    if (state.selectedRepoId) showLinkRepo(false);
  }, [state.selectedRepoId]);

  if (repo) return <RepoPane key={repo.id} repo={repo} />;
  return (
    <div className="codebase-pane">
      {linking || !state.repos.length ? (
        <LinkRepo onCancel={state.repos.length ? () => showLinkRepo(false) : undefined} />
      ) : (
        <RepoHome />
      )}
    </div>
  );
}

function RepoPane({ repo }: { repo: LinkedRepo }) {
  const { state, dispatch } = useStore();
  const nav = useCodebaseNav();
  const [pullState, setPullState] = useState<PullListState>("open");
  const [focused, setFocused] = useState(false);
  const [rateRetry, setRateRetry] = useState(0);
  const pulls = usePullList(repo.id, pullState, rateRetry);
  const bound = findBoundAgent(state.sessions, { repoId: repo.id });
  const actions = useRepoActions(repo, bound);
  const { busy, openingLabel, dockerBlock } = actions;
  const agents = useMemo(
    () => state.sessions.filter((session) => session.repoId === repo.id && !session.archived),
    [state.sessions, repo.id],
  );
  const jobs = useMemo(
    () => state.automations.filter((item) => item.repoId === repo.id),
    [state.automations, repo.id],
  );

  // A picked pull request or issue is what is on screen, wherever it was picked. Leaving its tab
  // lets go of it, so picking the same one again from elsewhere opens it again.
  const tab: RepoTab = state.selectedPullNumber
    ? "pulls"
    : state.selectedIssueNumber
      ? "issues"
      : (nav.tabs[repo.id] ?? "overview");
  const [last, setLast] = useState<{ pulls?: number; issues?: number }>({});

  useEffect(() => {
    if (state.selectedPullNumber) {
      const number = state.selectedPullNumber;
      setLast((now) => ({ ...now, pulls: number }));
      setRepoTab(repo.id, "pulls");
    } else if (state.selectedIssueNumber) {
      const number = state.selectedIssueNumber;
      setLast((now) => ({ ...now, issues: number }));
      setRepoTab(repo.id, "issues");
    }
  }, [repo.id, state.selectedPullNumber, state.selectedIssueNumber]);

  function showTab(next: RepoTab) {
    actions.setError(null);
    setFocused(false);
    setRepoTab(repo.id, next);
    dispatch({ type: "selectPull", number: next === "pulls" ? (last.pulls ?? null) : null });
    dispatch({ type: "selectIssue", number: next === "issues" ? (last.issues ?? null) : null });
  }

  // Anonymous quota ran out: try again on our own once it resets (capped at an hour).
  useEffect(() => {
    const minutes = forgeRateLimitResetMinutes(pulls.error);
    if (minutes == null) return;
    const id = window.setTimeout(
      () => setRateRetry((n) => n + 1),
      Math.min(minutes, 60) * 60_000 + 5_000,
    );
    return () => window.clearTimeout(id);
  }, [pulls.error]);

  const webUrl = repoWebUrl(repo.checkout.url);
  const forge = forgeLabel(repo.checkout.forge);
  const listTab = tab === "pulls" || tab === "issues";
  // The open pull request or issue shows its own action errors; don't repeat them here.
  const inDetail =
    (tab === "pulls" && Boolean(state.activePull)) ||
    (tab === "issues" && Boolean(state.activeIssue)) ||
    tab === "code";
  const topError = (inDetail ? null : actions.error) ?? (tab === "issues" ? null : pulls.error);

  return (
    <div className={`codebase-pane${focused ? " pr-focus" : ""}`}>
      <div className="codebase-head">
        <div className="codebase-tabs" role="tablist" aria-label="Repo sections">
          {REPO_TABS.map((id) => {
            const count =
              id === "pulls" ? repo.openPullCount : id === "issues" ? repo.openIssueCount : 0;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={tab === id}
                className={tab === id ? "active" : ""}
                onClick={() => {
                  if (tab !== id) showTab(id);
                }}
              >
                {TAB_LABEL[id]}
                {/* Counts are open-only; a 0 next to a list of merged PRs read as wrong. */}
                {count ? (
                  <span className="tab-count" title={`${count} open`}>
                    {count}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
        <div className="row-actions">
          {webUrl ? (
            <a
              className={`forge-badge forge-link ${repo.checkout.forge}`}
              href={webUrl}
              target="_blank"
              rel="noreferrer"
              title={`Open ${repo.name} on ${forge}`}
            >
              {forge}
              <IconArrowUpRight />
            </a>
          ) : (
            <span className={`forge-badge ${repo.checkout.forge}`}>{forge}</span>
          )}
          <BusyButton
            className="btn small"
            busy={busy || Boolean(openingLabel)}
            busyLabel={openingLabel ?? "Open in IDE"}
            onClick={() => void actions.openInIde()}
          >
            Open in IDE
          </BusyButton>
          <button
            type="button"
            className={`btn small${listTab ? "" : " primary"}`}
            disabled={busy}
            onClick={() => void actions.startAgent(Boolean(bound))}
          >
            {bound ? "Continue" : "Start agent"}
          </button>
          <OverflowMenu
            label={<IconMore />}
            title="Repo actions"
            toggleClassName="btn icon ghost"
            align="right"
          >
            {bound ? (
              <MenuItem disabled={busy} onClick={() => void actions.startAgent(false)}>
                New agent
              </MenuItem>
            ) : null}
            <MenuItem disabled={busy} onClick={() => void actions.startAgent(true)}>
              Open product
            </MenuItem>
            <MenuItem disabled={busy} onClick={() => void actions.startSetup()}>
              Setup environment
            </MenuItem>
            <MenuItem disabled={busy} onClick={() => void actions.startGarden()}>
              Garden
            </MenuItem>
            {actions.hostAllowed ? (
              <MenuItem disabled={busy} onClick={() => void actions.startGarden(undefined, "host")}>
                Garden on Host
              </MenuItem>
            ) : null}
            <MenuItem onClick={() => dispatch({ type: "newAutomation", open: true })}>
              New job
            </MenuItem>
            <MenuItem
              disabled={busy}
              onClick={() =>
                void actions.run("Could not fetch", async () => {
                  dispatch({ type: "repo", repo: await api.refreshRepo(repo.id) });
                  await pulls.reload();
                })
              }
            >
              Fetch from {forge}
            </MenuItem>
            <MenuSep />
            <MenuItem danger disabled={busy} onClick={() => void actions.unlink()}>
              Unlink
            </MenuItem>
          </OverflowMenu>
        </div>
      </div>
      {topError ? <ErrorBanner error={topError} /> : null}
      {dockerBlock ? (
        <DockerDownCallout
          detail={dockerBlock.detail}
          hostLabel="Start on Host instead"
          onHost={dockerBlock.host}
          onReady={() => {
            actions.setDockerBlock(null);
            dockerBlock.retry();
          }}
          onDismiss={() => actions.setDockerBlock(null)}
          busy={busy}
        />
      ) : null}
      {actions.ideOpen && !(tab === "pulls" && state.activePull) ? (
        <IdeOpenBanner open={actions.ideOpen} progress={actions.cloneProgress} />
      ) : null}
      {tab === "overview" ? (
        <RepoOverview
          repo={repo}
          pulls={pulls}
          agents={agents.length}
          jobs={jobs.length}
          onTab={showTab}
          onPull={(number) => dispatch({ type: "selectPull", number })}
        />
      ) : tab === "code" ? (
        <RepoCode repo={repo} actions={actions} />
      ) : tab === "pulls" ? (
        <PullInbox
          repo={repo}
          list={pulls}
          listState={pullState}
          onListState={setPullState}
          actions={actions}
          focused={focused}
          onFocus={setFocused}
        />
      ) : tab === "issues" && repo.checkout.forge === "azuredevops" ? (
        <EmptyHint title="Locus does not list Azure DevOps work items. Open them on Azure DevOps." />
      ) : tab === "issues" ? (
        <IssueInbox
          repo={repo}
          actions={actions}
          retry={rateRetry}
          focused={focused}
          onFocus={setFocused}
        />
      ) : tab === "agents" ? (
        <RepoAgents repo={repo} agents={agents} jobs={jobs} actions={actions} />
      ) : tab === "architecture" ? (
        <ArchitecturePane repoId={repo.id} repoName={repo.name} />
      ) : (
        <RepoSettings repo={repo} actions={actions} />
      )}
    </div>
  );
}
