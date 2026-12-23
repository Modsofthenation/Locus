import { useCallback, useEffect, useMemo, useState } from "react";
import {
  buildPreMergeBoard,
  diffStats,
  forgeLabel,
  latestPullVerdict,
  parseDiffLayout,
  visibleReviewAssistantText,
  type ChatMessage,
  type LinkedRepo,
  type PullMergeMethod,
  type PullRequestDetail,
  type PullReviewCommentInput,
} from "@locus/shared";
import { patchFilesFromPull, type DiffLineRef } from "@/components/chat/PatchCard";
import { IconCompress, IconExpand, IconMore } from "@/components/layout/Icons";
import { MenuItem, MenuSep, OverflowMenu } from "@/components/layout/OverflowMenu";
import { Tooltip } from "@/components/layout/Tooltip";
import { api } from "@/lib/api";
import { clearReviewDraft, patchReviewDraft, reviewDraft, useCodebaseNav } from "@/lib/codebaseNav";
import { askConfirm } from "@/lib/dialog";
import { repoCommitUrl } from "@/lib/repoLinks";
import { verdictLabel, verdictTone, withRiskConfirm } from "@/lib/riskGate";
import { formatAgo } from "@/lib/timeAgo";
import { useStore } from "@/state/store";
import { ChangeStackPanel } from "./ChangeStackPanel";
import { ErrorBanner, IdeOpenBanner, Markdown, plural, pullChip } from "./codebaseShared";
import { LoadPathPanel } from "./LoadPathPanel";
import { PullChecks } from "./PullChecks";
import { PullConversation } from "./PullConversation";
import { PullFiles, jumpToFile } from "./PullFiles";
import { deltaTone, fileDelta } from "./PullFileTree";
import { PullMergeBox } from "./PullMergeBox";
import { PullReviewForm } from "./PullReviewForm";
import { usePullBrief } from "./useCodebaseData";
import type { RepoActions } from "./useRepoActions";

export type PullTab = "overview" | "files" | "conversation" | "stack" | "commits" | "checks";

const ALREADY_SENT = /^(\d+) of \d+ line comments were sent/;

function latestAssistantText(messages: ChatMessage[] | undefined): string | undefined {
  const last = [...(messages ?? [])]
    .reverse()
    .find((row) => row.role === "assistant" && row.content.trim());
  return (last ? visibleReviewAssistantText(last.content).trim() : "") || undefined;
}

export function PullDetail(props: {
  repo: LinkedRepo;
  pull: PullRequestDetail;
  actions: RepoActions;
  focused: boolean;
  onFocus: (focused: boolean) => void;
  /** The pull changed on the forge, so the list beside it is out of date. */
  onChanged: () => void;
}) {
  const { repo, pull, actions, focused, onFocus, onChanged } = props;
  const { busy, openingLabel } = actions;
  const { state, dispatch } = useStore();
  const nav = useCodebaseNav();
  const draft = reviewDraft(nav, repo.id, pull.number);
  const [tab, setTab] = useState<PullTab>("overview");
  const [selected, setSelected] = useState<DiffLineRef | null>(null);
  const [lineBody, setLineBody] = useState("");
  const [focusPath, setFocusPath] = useState<string | null>(null);
  const [jumpPath, setJumpPath] = useState<string | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [stackLayer, setStackLayer] = useState<string | null>(null);
  const [stackToken, setStackToken] = useState(0);
  const brief = usePullBrief({
    repo,
    number: pull.number,
    pull,
    stackOpen: tab === "stack",
    actions,
  });

  // Comments and checks come back without the diff changing. Keeping the same files then keeps
  // the ones you opened open.
  const filesKey = `${pull.headSha}:${pull.files.map((file) => `${file.path}=${file.patch?.length ?? 0}`).join()}`;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const files = useMemo(() => patchFilesFromPull(pull.files), [filesKey]);
  const diff = useMemo(() => diffStats(files), [files]);
  const viewedPaths = useMemo(
    () => new Set(pull.files.filter((file) => file.viewed).map((file) => file.path)),
    [pull.files],
  );
  const preMerge = useMemo(
    () =>
      buildPreMergeBoard({
        checks: pull.checks,
        comments: pull.comments,
        files: pull.files,
        loadPath: brief.loadPath,
        stack: brief.stack,
      }),
    [pull.checks, pull.comments, pull.files, brief.loadPath, brief.stack],
  );
  const agents = state.sessions.filter((row) => row.repoId === repo.id && !row.archived);
  const lastReview = agents
    .filter((row) => row.kind === "review" && row.pull?.number === pull.number)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  const agentSummary = latestAssistantText(lastReview?.messages);
  const agentVerdict = latestPullVerdict(agents, {
    repoId: repo.id,
    number: pull.number,
  })?.verdict;

  useEffect(() => {
    if (focused) setTab((now) => (now === "stack" ? now : "files"));
  }, [focused]);

  useEffect(() => {
    if (tab !== "files" || !jumpPath) return;
    const id = requestAnimationFrame(() => {
      jumpToFile(jumpPath);
      setJumpPath(null);
    });
    return () => cancelAnimationFrame(id);
  }, [tab, jumpPath]);

  const showPull = useCallback(
    (next: PullRequestDetail) => dispatch({ type: "pull", pull: next }),
    [dispatch],
  );

  function openStack(layerId: string | null) {
    setStackLayer(layerId);
    setStackToken((token) => token + 1);
    setTab("stack");
  }

  function jumpTo(path: string) {
    setFocusPath(path);
    setJumpPath(path);
    setTab("files");
  }

  function openLoc(path?: string, line?: number, side?: "LEFT" | "RIGHT") {
    if (!path) return;
    setSelected(line ? { path, line, side: side === "LEFT" ? "LEFT" : "RIGHT" } : null);
    jumpTo(path);
  }

  const comment = (input: Parameters<typeof api.commentPull>[2]) =>
    actions.run("Comment failed", async () =>
      showPull(await api.commentPull(repo.id, pull.number, input)),
    );

  const commentOnLine = async () => {
    if (!selected || !lineBody.trim()) return;
    if (await comment({ ...selected, body: lineBody.trim() })) {
      setLineBody("");
      setSelected(null);
    }
  };

  const reply = (threadId: string | undefined, at: PullReviewCommentInput) =>
    comment({ body: at.body, path: at.path, line: at.line, side: at.side, threadId });

  async function submitReview() {
    const sent = await actions.run("Review failed", async () => {
      try {
        showPull(
          await api.reviewPull(repo.id, pull.number, {
            event: draft.event,
            body: draft.body.trim(),
            ...(draft.comments.length ? { comments: draft.comments, commitId: pull.headSha } : {}),
          }),
        );
      } catch (err) {
        const done = Number(ALREADY_SENT.exec(err instanceof Error ? err.message : "")?.[1]);
        if (done) {
          patchReviewDraft(repo.id, pull.number, { comments: draft.comments.slice(done) });
        }
        throw err;
      }
    });
    if (!sent) return;
    clearReviewDraft(repo.id, pull.number);
    setReviewing(false);
    onChanged();
  }

  async function merge(method: PullMergeMethod) {
    const waiting = draft.comments.length;
    const sure = await askConfirm({
      title: "Merge pull request?",
      body: waiting
        ? `Merge #${pull.number} into ${pull.baseRef}? Your review still has ${plural(waiting, "line comment")} that you have not sent.`
        : `Merge #${pull.number} into ${pull.baseRef} on ${forgeLabel(pull.forge)}?`,
      confirmLabel: "Merge",
      danger: true,
    });
    if (!sure) return;
    const merged = await actions.run("Merge failed", async () =>
      showPull(
        await withRiskConfirm((approveRisk) =>
          api.mergePull(repo.id, pull.number, { approveRisk, method }),
        ),
      ),
    );
    if (merged) onChanged();
  }

  async function update(input: { state?: "open" | "closed"; draft?: boolean }) {
    if (input.state === "closed") {
      const sure = await askConfirm({
        title: `Close #${pull.number}?`,
        body: "Nothing is merged. You can reopen it later.",
        confirmLabel: "Close pull request",
        danger: true,
      });
      if (!sure) return;
    }
    const done = await actions.run("Could not update the pull request", async () =>
      showPull(await api.updatePull(repo.id, pull.number, input)),
    );
    if (done) onChanged();
  }

  async function saveDiffLayout(next: ReturnType<typeof parseDiffLayout>) {
    const config = state.config;
    if (!config) return;
    await actions.run("Could not save the diff layout", async () =>
      dispatch({
        type: "config",
        config: await api.saveConfig({ ...config, diffLayout: next }),
      }),
    );
  }

  const toggleViewed = (path: string, viewed: boolean) =>
    void api
      .setPullFileViewed(repo.id, pull.number, path, viewed)
      .then(showPull)
      .catch((err) =>
        actions.setError(err instanceof Error ? err.message : "Could not update viewed file"),
      );

  const openInIde = (focus?: { path?: string; line?: number }) =>
    void actions.openPrInIde(pull, files, focus);
  const startFix = () => void actions.startFix(pull.number, brief.flushNotes);
  const startReview = () => void actions.startReview(pull.number, brief.flushNotes);

  const chip = pullChip(pull);
  // Merged or closed: an agent review or fix can't change the outcome any more.
  const over = pull.state === "merged" || pull.state === "closed";
  const isDraft = pull.state === "draft" || pull.draft === true;
  const layout = parseDiffLayout(state.config?.diffLayout);
  const talk = pull.comments.length + (pull.reviews?.filter((row) => row.body).length ?? 0);
  const tabs: Array<{ id: PullTab; label: string; count?: number }> = [
    { id: "overview", label: "Overview" },
    { id: "files", label: "Files", count: pull.files.length },
    { id: "conversation", label: "Conversation", count: talk },
    { id: "stack", label: "Stack", count: brief.stack?.cohorts.length },
    { id: "commits", label: "Commits", count: pull.commits.length },
    { id: "checks", label: "Checks", count: pull.checks.length },
  ];

  return (
    <div className="pr-detail" aria-busy={openingLabel ? true : undefined}>
      <div className="pr-detail-head">
        <div className="pr-hero-main">
          <h2>
            {pull.title} <span className="pr-id">#{pull.number}</span>
          </h2>
          <p className="pr-branches">
            <span className={`pr-state-chip ${chip.tone}`}>{chip.label}</span>
            {pull.author ? <span>{pull.author}</span> : null}
            <code>{pull.headRef}</code>
            <span aria-hidden>→</span>
            <code>{pull.baseRef}</code>
            <span className="cb-diffstat">
              <span className="add">+{diff.additions}</span>{" "}
              <span className="del">−{diff.deletions}</span>
            </span>
            <span className="hint">updated {formatAgo(pull.updatedAt)}</span>
          </p>
        </div>
        <div className="row-actions">
          {over ? (
            <button type="button" className="btn small primary" onClick={() => openStack(null)}>
              View change stack
            </button>
          ) : (
            <>
              <button type="button" className="btn small" disabled={busy} onClick={startFix}>
                Fix with agent
              </button>
              <button
                type="button"
                className="btn small primary"
                disabled={busy}
                onClick={startReview}
              >
                Review with agent
              </button>
            </>
          )}
          <Tooltip label={focused ? "Exit full-screen diff" : "Open diff full screen"}>
            <button
              type="button"
              className={`btn icon ghost ${focused ? "on" : ""}`}
              aria-pressed={focused}
              onClick={() => onFocus(!focused)}
            >
              {focused ? <IconCompress /> : <IconExpand />}
            </button>
          </Tooltip>
          <OverflowMenu
            label={<IconMore />}
            title="Pull request actions"
            toggleClassName="btn icon ghost"
            align="right"
          >
            {over ? (
              <MenuItem disabled={busy} onClick={startReview}>
                Review with agent
              </MenuItem>
            ) : null}
            <MenuItem disabled={busy} onClick={() => openInIde()}>
              {openingLabel ?? "Open PR in IDE"}
            </MenuItem>
            <MenuItem disabled={busy} onClick={() => void actions.startAgent(false)}>
              Start agent
            </MenuItem>
            {over ? null : (
              <MenuItem disabled={busy} onClick={() => void actions.startGarden(pull.number)}>
                Garden with agent
              </MenuItem>
            )}
            {over || !actions.hostAllowed ? null : (
              <MenuItem
                disabled={busy}
                onClick={() => void actions.startGarden(pull.number, "host")}
              >
                Garden on Host
              </MenuItem>
            )}
            {pull.url ? (
              <MenuItem onClick={() => window.open(pull.url, "_blank", "noopener")}>
                Open on {forgeLabel(pull.forge)}
              </MenuItem>
            ) : null}
            {over ? null : <MenuSep />}
            {over || isDraft ? null : (
              <MenuItem disabled={busy} onClick={() => void update({ draft: true })}>
                Convert to draft
              </MenuItem>
            )}
            {over ? null : (
              <MenuItem danger disabled={busy} onClick={() => void update({ state: "closed" })}>
                Close pull request
              </MenuItem>
            )}
          </OverflowMenu>
        </div>
      </div>
      {actions.ideOpen ? (
        <IdeOpenBanner open={actions.ideOpen} progress={actions.cloneProgress} />
      ) : null}
      {actions.error ? <ErrorBanner error={actions.error} /> : null}
      <div className="codebase-tabs" role="tablist" aria-label="Pull request sections">
        {tabs.map((row) => (
          <button
            key={row.id}
            type="button"
            role="tab"
            aria-selected={tab === row.id}
            className={tab === row.id ? "active" : ""}
            onClick={() => (row.id === "stack" ? openStack(null) : setTab(row.id))}
          >
            {row.label}
            {row.count ? <span className="tab-count">{row.count}</span> : null}
          </button>
        ))}
      </div>
      {tab === "overview" ? (
        <div className="pr-overview">
          <PullMergeBox
            pull={pull}
            loadPath={brief.loadPath}
            busy={busy}
            onMerge={(method) => void merge(method)}
            onUpdate={(input) => void update(input)}
            onOpenChecks={() => setTab("checks")}
            onFix={startFix}
          />
          <section className="cb-description">
            <h3>Description</h3>
            {pull.body?.trim() ? (
              <Markdown text={pull.body} />
            ) : (
              <p className="hint">No description.</p>
            )}
          </section>
          <section>
            <h3>
              Agent summary
              {agentVerdict ? (
                <span
                  className={`pill pr-verdict is-${verdictTone(agentVerdict)}`}
                  title={agentVerdict.reasons.join("\n") || undefined}
                  data-testid="pr-verdict"
                >
                  {verdictLabel(agentVerdict)}
                </span>
              ) : null}
            </h3>
            {agentSummary ? (
              <Markdown text={agentSummary} />
            ) : (
              <p className="hint">No agent summary yet. Review with agent to generate one.</p>
            )}
          </section>
          <section>
            <h3>Files changed</h3>
            {files.length === 0 ? <p className="hint">No files.</p> : null}
            <ul className="pr-changed-files">
              {files.map((file) => {
                const delta = fileDelta(file);
                return (
                  <li key={file.path}>
                    <button type="button" onClick={() => jumpTo(file.path)}>
                      <span className="patch-path">{file.path}</span>
                      <span className={deltaTone(delta)}>{delta}</span>
                    </button>
                    <button
                      type="button"
                      className="btn small ghost pr-open-ide"
                      disabled={busy}
                      onClick={() => openInIde({ path: file.path })}
                    >
                      {openingLabel ?? "Open in IDE"}
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
          <section>
            <h3>Change stack</h3>
            {!brief.stack?.cohorts.length ? (
              <p className="hint">A layer-by-layer walkthrough appears once the pull files load.</p>
            ) : (
              <ul className="pr-stack-overview">
                {brief.stack.cohorts.map((cohort, index) => (
                  <li key={cohort.id}>
                    <button type="button" onClick={() => openStack(cohort.layers[0]?.id ?? null)}>
                      <span>
                        {index + 1}. {cohort.title}
                      </span>
                      <span className="hint">{plural(cohort.layers.length, "layer")}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <LoadPathPanel
            review={brief.loadPath}
            notes={brief.notes}
            busy={busy}
            onNotes={brief.setNotes}
            onSave={() => void brief.saveNotes()}
            onJumpToFile={jumpTo}
          />
        </div>
      ) : null}
      {tab === "stack" ? (
        <ChangeStackPanel
          stack={brief.stack}
          stale={Boolean(
            brief.stack &&
            ((brief.viewSha && brief.viewSha !== pull.headSha) ||
              (brief.stack.headSha && brief.stack.headSha !== pull.headSha)),
          )}
          busy={busy}
          pullFiles={files}
          pullHeadSha={pull.headSha}
          selected={selected}
          commentBody={lineBody}
          focused={focused}
          summarizing={brief.summarizing}
          revisions={brief.revisions}
          viewingSha={brief.viewSha || brief.stack?.headSha}
          onViewRevision={(sha) => void brief.viewRevision(sha)}
          onCommentBody={setLineBody}
          onSelectLine={setSelected}
          onComment={() => void commentOnLine()}
          onClearComment={() => setSelected(null)}
          onUpdate={() => void brief.refreshStack()}
          onJumpToFile={jumpTo}
          onOpenInIde={openInIde}
          openingLabel={openingLabel}
          onToggleFocus={() => onFocus(!focused)}
          layout={layout}
          viewedPaths={viewedPaths}
          onLayoutChange={(next) => void saveDiffLayout(next)}
          onToggleViewed={toggleViewed}
          preMerge={preMerge}
          focusLayerId={stackLayer}
          openToken={stackToken}
        />
      ) : null}
      {tab === "conversation" ? (
        <PullConversation
          pull={pull}
          draft={draft}
          busy={busy}
          openingLabel={openingLabel}
          onComment={(body) => comment({ body })}
          onReply={reply}
          onSubmitReview={() => void submitReview()}
          onOpenLoc={openLoc}
          onOpenInIde={openInIde}
        />
      ) : null}
      {tab === "commits" ? (
        <ul className="cb-rows commit-list">
          {pull.commits.length === 0 ? <li className="hint">No commits</li> : null}
          {pull.commits.map((row) => (
            <li key={row.sha} className="commit-row">
              <span className="cb-row-main">
                <strong>{row.message.split("\n")[0]}</strong>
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
      ) : null}
      {tab === "checks" ? (
        <PullChecks pull={pull} busy={busy} onFix={over ? undefined : startFix} />
      ) : null}
      {tab === "files" ? (
        <>
          <PullFiles
            pull={pull}
            files={files}
            diff={diff}
            focusPath={focusPath}
            onFocusPath={setFocusPath}
            selected={selected}
            onSelect={setSelected}
            body={lineBody}
            onBody={setLineBody}
            draft={draft}
            busy={busy}
            layout={layout}
            viewedPaths={viewedPaths}
            onLayoutChange={(next) => void saveDiffLayout(next)}
            onToggleViewed={toggleViewed}
            onOpenInIde={openInIde}
            onCommentNow={() => void commentOnLine()}
            onReply={reply}
          />
          {over ? null : (
            <div className="cb-review-bar">
              {reviewing ? (
                <PullReviewForm
                  pull={pull}
                  draft={draft}
                  busy={busy}
                  onSubmit={() => void submitReview()}
                />
              ) : (
                <span>
                  {draft.comments.length
                    ? `${plural(draft.comments.length, "line comment")} in your review, not sent`
                    : "Click a line to comment on it."}
                </span>
              )}
              <button
                type="button"
                className={`btn small${draft.comments.length && !reviewing ? " primary" : ""}`}
                aria-expanded={reviewing}
                onClick={() => setReviewing((now) => !now)}
              >
                {reviewing ? "Hide" : "Finish review"}
              </button>
            </div>
          )}
        </>
      ) : null}
    </div>
  );
}
