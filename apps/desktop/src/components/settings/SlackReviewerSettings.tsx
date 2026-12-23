import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  hasUsableKey,
  SLACK_REVIEWER_PROMPT_MAX,
  supportsPromptCompletion,
  isPromptCliProvider,
  cliPromptCharLimit,
  enabledSkills,
  estimateTokens,
  resolveSlackReviewerSkills,
  type GitForgeAccount,
  type AgentSkill,
  type AgentSession,
  type AiProvider,
  type IntegrationAccount,
  type SlackConversation,
  type SlackMember,
  type SlackReviewer,
  type SlackReviewerFeedback,
  type SlackReviewerStats,
  type SlackReviewActive,
  type SlackReviewRun,
  type SlackReviewRunsResponse,
  type SlackReviewerSettingsChange,
  slackReviewerPausedUntil,
  slackFindingTags,
  slackFindingWhere,
  type SlackReviewThread,
  type SlackReviewerPollStatus,
  type SlackReviewerPreset,
  type SlackReviewerToday,
  type DailyBudgetStatus,
  SLACK_REVIEWER_PRESETS,
  SLACK_REVIEWER_PRESET_INFO,
  type SlackReviewerPolling,
  type SlackStatus,
} from "@locus/shared";
import { api } from "@/lib/api";
import { isActiveSession } from "@/lib/dashboard";
import { sessionHasNeedsYou } from "@/lib/needsYou";
import { IconChevron } from "@/components/layout/Icons";
import { Select, type SelectOption } from "@/components/layout/Select";
import { BusyButton, InlineError } from "@/components/layout/Skeleton";
import { EmptyHint } from "@/components/layout/EmptyHero";
import { ModelPicker } from "./ModelPicker";
import { SlackReviewerAccuracy } from "./SlackReviewerAccuracy";
import { SlackReviewerBenchmark } from "./SlackReviewerBenchmark";
import { SlackReviewerRecentPreview } from "./SlackReviewerRecentPreview";
import {
  SlackReviewerDigestFields,
  SlackReviewerHealth,
  SlackReviewerPresetPicker,
} from "./SlackReviewerOps";
import { SlackReviewerShadows } from "./SlackReviewerShadows";
import { SlackReviewTraceToggle } from "./SlackReviewTraceView";
import { SlackReviewerLiveLogs } from "./SlackReviewerLiveLogs";
import { SlackReviewerPollingSettings } from "./SlackReviewerPollingSettings";
import { SlackReviewChats } from "./SlackReviewChats";
import {
  Ago,
  MetaLine,
  OpenChatButton,
  PrLink,
  SlackReviewRunRow,
  ViewReviewButton,
} from "./SlackReviewRunRow";
import {
  ReviewerInsights,
  ReviewersSummary,
  type ReviewerInsightData,
  type ReviewerMissing,
} from "./SlackReviewerInsights";
import { HowItWorks, SettingsSwitch, SettingsToggleRow } from "./SettingsBits";
import { FORGE_MODE_OPTIONS, SlackReviewerPostingSection } from "./SlackReviewerPostingSection";
import { SlackReviewerTriggersSection } from "./SlackReviewerTriggersSection";
import { SlackReviewerPerRepoSection } from "./SlackReviewerPerRepoSection";
import { SlackReviewerExecutionSection } from "./SlackReviewerExecutionSection";
import { SlackReviewerContextSection } from "./SlackReviewerContextSection";
import { SlackReviewerPersonaFields } from "./SlackReviewerPersonaFields";
import { SlackReviewerThreadSection } from "./SlackReviewerThreadSection";
import {
  SlackReviewerPausedState,
  SlackReviewerSlackChanges,
  useSlackChangeSync,
} from "./SlackReviewerSlackCommands";
import { SlackReviewerBudgetSection } from "./SlackReviewerBudgetSection";
import {
  SlackReviewerPreviewSection,
  SlackReviewerStatusSection,
} from "./SlackReviewerMessagesSection";

type Patch = Partial<SlackReviewer> | ((row: SlackReviewer) => SlackReviewer);

/** How often the run lists refresh while something is queued or running (same as Home). */
export const ACTIVE_REFRESH_MS = 5_000;
/** How often the run lists refresh when nothing is queued or running. */
export const IDLE_REFRESH_MS = 30_000;

export const SLACK_REVIEWER_PROMPT_PLACEHOLDER =
  "e.g. This is a TypeScript API on Postgres. Focus on missing auth checks, SQL built from strings, unhandled promise rejections, and migrations that lock large tables. Ignore formatting and naming.";

/** API providers plus local CLI agents; Cursor Cloud can't answer a single prompt. */
function promptProviders(providers: AiProvider[]): AiProvider[] {
  return providers.filter((row) => supportsPromptCompletion(row));
}

/** Add or remove a `/name` skill reference in a reviewer prompt. */
export function toggleSkillRef(prompt: string, name: string, on: boolean): string {
  const ref = `(?<=^|[\\s([{"'\`])\\/${name}(?=$|[\\s)\\]}.,;:!?"'\`])`;
  if (on) {
    if (new RegExp(ref, "i").test(prompt)) return prompt;
    const base = prompt.trimEnd();
    return base ? `${base} /${name}` : `/${name}`;
  }
  // Take the spaces in front of each reference with it, so "and /x, then" reads "and, then".
  return prompt.replace(new RegExp(`[ \\t]*${ref}`, "gi"), "").trim();
}

/**
 * What the server will use when this reviewer runs. Settings sees masked API keys, so a masked
 * key counts as present here; the server makes the final call with the real key.
 */
export function previewReviewerModel(
  reviewer: Pick<SlackReviewer, "providerId" | "model">,
  providers: AiProvider[],
  slack: IntegrationAccount | undefined,
):
  | { provider: AiProvider; model: string; source: "reviewer" | "slack" | "first"; cli: boolean }
  | undefined {
  const usable = (row: AiProvider) =>
    row.enabled &&
    supportsPromptCompletion(row) &&
    (hasUsableKey(row.apiKey, row.baseUrl, row.kind) || Boolean(row.apiKey?.includes("•")));
  const pick = (
    id: string | undefined,
    model: string | undefined,
    source: "reviewer" | "slack",
  ) => {
    const provider = id ? providers.find((row) => row.id === id) : undefined;
    if (!provider || !usable(provider)) return undefined;
    const cli = isPromptCliProvider(provider);
    const resolved = model || provider.defaultModel || provider.models[0] || "";
    if (!resolved && !cli) return undefined;
    return { provider, model: resolved || `${provider.name} default`, source, cli };
  };
  // Same rule as the server: a CLI agent is never the silent fallback.
  const first = providers.find((row) => usable(row) && !isPromptCliProvider(row));
  const firstModel = reviewer.model || first?.defaultModel || first?.models[0];
  return (
    pick(reviewer.providerId, reviewer.model, "reviewer") ??
    pick(slack?.defaultProviderId, reviewer.model || slack?.defaultModel, "slack") ??
    (first && firstModel
      ? { provider: first, model: firstModel, source: "first" as const, cli: false }
      : undefined)
  );
}

const REVIEW_VIEWS = [
  ["activity", "Activity"],
  ["chats", "Chats"],
  ["reviewers", "Reviewers"],
  ["diagnostics", "Diagnostics"],
] as const;

export function SlackReviewerSettings(props: {
  reviewers: SlackReviewer[];
  providers: AiProvider[];
  integrations: IntegrationAccount[];
  /** Settings → Skills; a reviewer prompt names the ones it uses as /name. */
  skills: AgentSkill[];
  expanded: string | null;
  onToggleExpand: (id: string) => void;
  /** Add a reviewer, optionally starting from a preset. */
  onAdd: (preset?: SlackReviewerPreset) => void;
  onPatch: (index: number, patch: Patch) => void;
  onRemove: (index: number) => void;
  /** Flush the Settings draft so a manual run uses what is on screen. */
  onPersist: () => Promise<boolean>;
  onOpenIntegrations: () => void;
  reviewChats?: AgentSession[];
  onOpenReviewChat?: (id: string) => void;
  /** Open a review's Slack thread in the Slack pane. */
  onOpenChat?: (channelId: string, threadTs: string) => void;
  /** Settings → Git accounts, to tell which repos can take a REVIEW.md proposal. */
  forges?: GitForgeAccount[];
  /** How often every reviewer polls (fixed, adaptive, smart). */
  polling?: SlackReviewerPolling;
  onPollingChange?: (next: SlackReviewerPolling) => void;
}) {
  const [view, setView] = useState<(typeof REVIEW_VIEWS)[number][0]>("activity");
  const [openReview, setOpenReview] = useState<string | null>(null);
  const viewReview = useCallback((id: string) => {
    setOpenReview(id);
    setView("chats");
  }, []);
  const slackAccount = props.integrations.find((row) => row.kind === "slack");
  const [status, setStatus] = useState<SlackStatus | null>(null);
  const [channels, setChannels] = useState<SlackConversation[]>([]);
  const [members, setMembers] = useState<{
    rows: SlackMember[];
    loading: boolean;
    error: string | null;
  }>({ rows: [], loading: false, error: null });
  const [runs, setRuns] = useState<SlackReviewRun[]>([]);
  const [feedback, setFeedback] = useState<Record<string, SlackReviewerFeedback>>({});
  const [stats, setStats] = useState<Record<string, SlackReviewerStats>>({});
  const [active, setActive] = useState<SlackReviewActive[]>([]);
  const [threads, setThreads] = useState<SlackReviewThread[]>([]);
  const [pollStatus, setPollStatus] = useState<Record<string, SlackReviewerPollStatus>>({});
  const [today, setToday] = useState<Record<string, SlackReviewerToday>>({});
  const [slackChanges, setSlackChanges] = useState<SlackReviewRunsResponse["slackChanges"]>();
  const [budget, setBudget] = useState<DailyBudgetStatus | null>(null);
  const [runsError, setRunsError] = useState<string | null>(null);

  const loadRuns = useCallback(async () => {
    try {
      const result = await api.slackReviewerRuns();
      setRuns(result.runs);
      setFeedback(result.feedback ?? {});
      setStats(result.stats ?? {});
      setActive(result.active ?? []);
      setThreads(result.threads ?? []);
      setPollStatus(result.polling ?? {});
      setToday(result.today ?? {});
      setSlackChanges(result.slackChanges ?? {});
      setRunsError(null);
    } catch (err) {
      setRunsError(err instanceof Error ? err.message : "Could not load recent reviews");
    }
    // Today's spend and the daily cap, for the spend gauges. Optional: the gauges hide without it.
    try {
      if (typeof api.budgets === "function") setBudget((await api.budgets()).status ?? null);
    } catch {
      setBudget(null);
    }
  }, []);

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const next = await api.slackStatus();
        if (!live) return;
        setStatus(next);
        if (next.connected) {
          setMembers((m) => ({ ...m, loading: true }));
          void api.slackUsers().then(
            (rows) => live && setMembers({ rows, loading: false, error: null }),
            (err: unknown) =>
              live &&
              setMembers({
                rows: [],
                loading: false,
                error: err instanceof Error ? err.message : "Could not load Slack members",
              }),
          );
          const rows = await api.slackConversations();
          if (live)
            setChannels(rows.filter((row) => row.kind === "channel" || row.kind === "private"));
        }
      } catch {
        if (live) setStatus({ connected: false, socket: "down" });
      }
    })();
    void loadRuns();
    return () => {
      live = false;
    };
  }, [loadRuns]);

  // Keep the lists current like Home does: fast while something is queued or running, so it
  // moves to Recent reviews when it ends, and slowly otherwise to pick up new reviews.
  const busy = active.length > 0;
  useEffect(() => {
    const timer = window.setInterval(
      () => void loadRuns(),
      busy ? ACTIVE_REFRESH_MS : IDLE_REFRESH_MS,
    );
    return () => window.clearInterval(timer);
  }, [busy, loadRuns]);

  const reviewerName = (id: string) => props.reviewers.find((row) => row.id === id)?.name;
  // Settings changed from Slack (`@Locus quieter`): into the draft, so a save here keeps them.
  useSlackChangeSync(slackChanges, props.reviewers, props.onPatch);

  // Per-reviewer insight data: newest run, what is queued or running, and the stats window.
  const insights = useMemo(() => {
    const out: Record<string, ReviewerInsightData> = {};
    for (const row of props.reviewers) {
      out[row.id] = {
        stats: stats[row.id],
        feedback: feedback[row.id],
        today: today[row.id],
        active: active.filter((item) => item.reviewerId === row.id),
        lastRun: runs.find((run) => run.reviewerId === row.id && !run.dryRun),
        poll: pollStatus[row.id],
      };
    }
    return out;
  }, [props.reviewers, stats, feedback, today, active, runs, pollStatus]);
  const missingFor = (row: SlackReviewer): ReviewerMissing | undefined =>
    !row.channelId
      ? "channel"
      : !previewReviewerModel(row, props.providers, slackAccount)
        ? "model"
        : undefined;
  const focusReviewer = (id: string) => {
    if (props.expanded !== id) props.onToggleExpand(id);
    window.requestAnimationFrame(() =>
      document
        .querySelector(`[data-testid="slack-reviewer-${CSS.escape(id)}"]`)
        ?.scrollIntoView?.({ block: "start", behavior: "smooth" }),
    );
  };
  const showSlackActivity = Boolean(
    props.reviewers.length || runs.length || active.length || threads.length,
  );

  return (
    <div className="slack-reviewers review-workspace-content" data-testid="slack-reviewers">
      <nav className="review-workspace-nav" aria-label="Reviews">
        {REVIEW_VIEWS.map(([id, label]) => (
          <button
            key={id}
            type="button"
            className="review-view-button"
            aria-current={id === view ? "page" : undefined}
            aria-controls={`review-view-${id}`}
            onClick={() => setView(id)}
          >
            {label}
          </button>
        ))}
      </nav>

      <section
        className="settings-body"
        id="review-view-reviewers"
        hidden={view !== "reviewers"}
        aria-label="Slack reviewers"
      >
        <header className="review-panel-head">
          <div>
            <h3>Slack reviewers</h3>
            <p className="hint">
              Watch a Slack channel for pull requests and review them automatically.
            </p>
          </div>
          <button
            type="button"
            className="btn primary small"
            data-testid="slack-reviewer-add"
            onClick={() => props.onAdd()}
          >
            Add reviewer
          </button>
        </header>
        <HowItWorks testId="slack-reviewers-how" summary="How Slack reviews work">
          <p>
            A reviewer polls its channel every 20 seconds by default (see Polling in Diagnostics:
            fixed, adaptive, or smart). Top-level posts with a GitHub, GitLab, or Bitbucket PR link
            start a review. Thread replies and bot posts are ignored. On first start it skips the
            channel&apos;s backlog.
          </p>
          <p>
            Lockfiles, generated files, and binaries are dropped. Unchanged lines are trimmed, and
            the diff is capped by the token budget below. By default the PR is cloned so the model
            can check callers and tests, and it also sees CI status, the issues the PR closes, and
            the repo&apos;s own AGENTS.md / CONTRIBUTING.md. A PR is reviewed once per commit:
            posting it again without new commits gets &quot;already reviewed&quot;. Spend counts
            toward your daily budget caps.
          </p>
          <p>
            In the review thread people can say &quot;re-review&quot;, &quot;won&apos;t fix
            #2&quot;, or @-mention the reviewer with a question. 👍 / 👎 on the final message count
            towards the reviewer&apos;s accuracy stats.
          </p>
          <p>
            Unlike Ask Locus, a reviewer posts status lines without Approve / Deny, and only in the
            thread of the post that asked. PR descriptions and diffs are treated as untrusted data.
          </p>
        </HowItWorks>

        {status && !status.connected ? (
          <div className="slack-reviewer-callout" data-testid="slack-reviewers-signin">
            <p>
              Sign in with Slack first. Reviewers read the channel and reply as you or the Locus
              bot.
            </p>
            <button type="button" className="btn small" onClick={props.onOpenIntegrations}>
              Open Integrations
            </button>
          </div>
        ) : null}

        {props.reviewers.length > 1 ? (
          <ReviewersSummary
            rows={props.reviewers.map((row) => {
              const missing = missingFor(row);
              return {
                id: row.id,
                name: row.name || "PR reviewer",
                enabled: row.enabled,
                on: row.enabled && !missing,
                missing,
                data: insights[row.id]!,
              };
            })}
            budget={budget}
            onFocus={focusReviewer}
          />
        ) : null}

        {props.reviewers.length === 0 ? (
          <>
            <EmptyHint
              title="No reviewers yet."
              lead="Add one, pick a channel, and write what it should look for. Or start from a preset."
              testId="slack-reviewers-empty"
            />
            <div
              className="slack-reviewer-start-presets"
              role="group"
              aria-label="Start from a preset"
              data-testid="slack-reviewers-start-presets"
            >
              {SLACK_REVIEWER_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  className="slack-reviewer-start-preset"
                  data-testid={`slack-reviewer-start-${preset}`}
                  onClick={() => props.onAdd(preset)}
                >
                  <strong>{SLACK_REVIEWER_PRESET_INFO[preset].label}</strong>
                  <span>{SLACK_REVIEWER_PRESET_INFO[preset].description}</span>
                </button>
              ))}
            </div>
          </>
        ) : (
          props.reviewers.map((reviewer, i) => (
            <SlackReviewerCard
              key={reviewer.id}
              reviewer={reviewer}
              providers={props.providers}
              skills={props.skills}
              slackAccount={slackAccount}
              canPostAsBot={status?.canPostAsBot}
              me={
                status?.connected
                  ? { name: status.userName, avatarUrl: status.avatarUrl }
                  : undefined
              }
              channels={channels}
              members={members}
              feedback={feedback[reviewer.id]}
              stats={stats[reviewer.id]}
              insight={insights[reviewer.id]!}
              budget={budget}
              runs={runs}
              slackChanges={slackChanges?.[reviewer.id]}
              onOpenChat={props.onOpenChat}
              onView={viewReview}
              expanded={props.expanded === reviewer.id}
              onToggleExpand={() => props.onToggleExpand(reviewer.id)}
              onPatch={(patch) => props.onPatch(i, patch)}
              onRemove={() => props.onRemove(i)}
              onPersist={props.onPersist}
              onRunCheck={loadRuns}
              onRan={(run) => setRuns((rows) => [run, ...rows].slice(0, 50))}
              forges={props.forges}
            />
          ))
        )}
      </section>

      <section
        className="review-chats-view"
        id="review-view-chats"
        hidden={view !== "chats"}
        aria-label="Review chats"
      >
        {view === "chats" ? (
          <SlackReviewChats
            selected={openReview}
            onSelect={setOpenReview}
            reviewers={props.reviewers}
            onOpenChat={props.onOpenChat}
          />
        ) : null}
      </section>

      <section
        className="settings-body review-activity"
        id="review-view-activity"
        hidden={view !== "activity"}
        aria-label="Review activity"
      >
        {showSlackActivity || runsError ? (
          <>
            <div className="slack-reviewer-runs-head">
              <h3>Slack reviews in progress</h3>
              <button type="button" className="btn small ghost" onClick={() => void loadRuns()}>
                Refresh
              </button>
            </div>
            {runsError ? <InlineError message={runsError} onRetry={() => void loadRuns()} /> : null}
            {active.length === 0 ? (
              <p className="hint" data-testid="slack-reviewer-active-empty">
                Nothing queued or running.
              </p>
            ) : (
              <ul className="slack-reviewer-runs" data-testid="slack-reviewer-active">
                {active.map((row) => (
                  <li
                    key={`${row.reviewerId}-${row.kind}-${row.pr}-${row.since}`}
                    className={`slack-reviewer-run ${row.status}`}
                  >
                    <span className={`slack-reviewer-outcome ${row.status}`}>
                      {row.status === "running"
                        ? row.kind === "answer"
                          ? "Answering"
                          : "Reviewing"
                        : "Queued"}
                    </span>
                    <PrLink url={row.url} pr={row.pr} />
                    <MetaLine
                      parts={[
                        reviewerName(row.reviewerId),
                        row.dryRun ? "dry run" : undefined,
                        <Ago key="at" iso={row.since} prefix="started " />,
                      ]}
                    />
                    <ViewReviewButton conversationId={row.conversationId} onView={viewReview} />
                    <OpenChatButton
                      channelId={row.channelId}
                      threadTs={row.threadTs}
                      onOpenChat={props.onOpenChat}
                    />
                    <SlackReviewTraceToggle traceId={row.traceId} />
                  </li>
                ))}
              </ul>
            )}
          </>
        ) : null}
        {props.reviewChats?.length ? (
          <>
            <div className="slack-reviewer-runs-head">
              <h3>Agent review chats</h3>
            </div>
            <ul className="slack-reviewer-runs">
              {props.reviewChats.map((chat) => (
                <li className="slack-reviewer-run" key={chat.id}>
                  <span className="slack-reviewer-outcome">
                    {sessionHasNeedsYou(chat)
                      ? "Needs you"
                      : isActiveSession(chat)
                        ? "Running"
                        : chat.status === "error"
                          ? "Failed"
                          : "Open"}
                  </span>
                  <button
                    type="button"
                    className="btn small ghost review-chat-title"
                    onClick={() => props.onOpenReviewChat?.(chat.id)}
                  >
                    {chat.title}
                  </button>
                  <Ago iso={chat.updatedAt} />
                </li>
              ))}
            </ul>
          </>
        ) : null}
        {showSlackActivity ? (
          <>
            <div className="slack-reviewer-runs-head">
              <h3>Recent Slack reviews</h3>
            </div>
            {runs.length === 0 && !runsError ? (
              <p className="hint" data-testid="slack-reviewer-runs-empty">
                No reviews yet.
              </p>
            ) : (
              <ul className="slack-reviewer-runs" data-testid="slack-reviewer-runs">
                {runs.map((run) => (
                  <SlackReviewRunRow
                    key={`${run.reviewerId}-${run.pr}-${run.at}`}
                    run={run}
                    reviewerName={reviewerName(run.reviewerId)}
                    onOpenChat={props.onOpenChat}
                    onView={viewReview}
                  />
                ))}
              </ul>
            )}
          </>
        ) : null}
        {threads.length ? (
          <details className="review-thread-disclosure">
            <summary>Watched Slack threads ({threads.length})</summary>
            <ul className="slack-reviewer-runs" data-testid="slack-reviewer-threads">
              {threads.map((row) => (
                <li
                  key={`${row.reviewerId}-${row.channelId}-${row.threadTs}`}
                  className="slack-reviewer-run"
                >
                  <PrLink url={row.url} pr={row.pr} />
                  <MetaLine
                    parts={[
                      reviewerName(row.reviewerId),
                      row.answers
                        ? `${row.answers} question${row.answers === 1 ? "" : "s"} answered`
                        : undefined,
                      <Ago key="at" iso={row.at} prefix="last review " />,
                    ]}
                  />
                  <OpenChatButton
                    channelId={row.channelId}
                    threadTs={row.threadTs}
                    onOpenChat={props.onOpenChat}
                  />
                </li>
              ))}
            </ul>
          </details>
        ) : null}
        {!showSlackActivity && !runsError ? (
          <div className="review-activity-empty">
            <p className="hint">
              {props.reviewChats?.length
                ? "Add a Slack reviewer to review pull requests posted in a channel."
                : "Review chats opened from Codebase and reviews started in Slack appear here."}
            </p>
            <button type="button" className="btn small" onClick={() => setView("reviewers")}>
              Set up a Slack reviewer
            </button>
          </div>
        ) : null}
      </section>

      <section
        className="settings-body"
        id="review-view-diagnostics"
        hidden={view !== "diagnostics"}
        aria-label="Review diagnostics"
      >
        {props.onPollingChange ? (
          <SlackReviewerPollingSettings
            polling={props.polling}
            status={pollStatus}
            reviewers={props.reviewers}
            onChange={props.onPollingChange}
          />
        ) : null}
        {view === "diagnostics" ? <SlackReviewerLiveLogs reviewerName={reviewerName} /> : null}
      </section>
    </div>
  );
}

const CARD_TABS = [
  ["overview", "Overview"],
  ["setup", "Setup"],
  ["behaviour", "Behaviour"],
  ["advanced", "Advanced"],
] as const;
type CardTab = (typeof CARD_TABS)[number][0];

/** Runs listed on a reviewer's Overview tab. */
const RECENT_RUNS_ON_CARD = 5;

/**
 * One tab's content. Every panel stays mounted (hidden when not selected), so a section keeps
 * its open disclosures and unsaved field text while you switch tabs.
 */
function CardPanel(props: {
  reviewerId: string;
  id: CardTab;
  active: CardTab;
  children: ReactNode;
}) {
  return (
    <div
      role="tabpanel"
      id={`reviewer-panel-${props.reviewerId}-${props.id}`}
      aria-labelledby={`reviewer-tab-${props.reviewerId}-${props.id}`}
      className="slack-reviewer-panel"
      data-testid={`slack-reviewer-panel-${props.id}-${props.reviewerId}`}
      hidden={props.id !== props.active}
    >
      {props.children}
    </div>
  );
}

function SlackReviewerCard(props: {
  reviewer: SlackReviewer;
  providers: AiProvider[];
  skills: AgentSkill[];
  slackAccount?: IntegrationAccount;
  canPostAsBot?: boolean;
  me?: { name?: string; avatarUrl?: string };
  channels: SlackConversation[];
  members?: { rows: SlackMember[]; loading: boolean; error: string | null };
  feedback?: SlackReviewerFeedback;
  stats?: SlackReviewerStats;
  insight: ReviewerInsightData;
  budget?: DailyBudgetStatus | null;
  /** Recent runs of every reviewer; the Overview tab lists this reviewer's. */
  runs: SlackReviewRun[];
  /** Settings changed from Slack, newest first. */
  slackChanges?: SlackReviewerSettingsChange[];
  onOpenChat?: (channelId: string, threadTs: string) => void;
  /** Read a review in Reviews → Chats. */
  onView?: (conversationId: string) => void;
  expanded: boolean;
  onToggleExpand: () => void;
  onPatch: (patch: Patch) => void;
  onRemove: () => void;
  onPersist: () => Promise<boolean>;
  onRunCheck: () => Promise<void>;
  onRan: (run: SlackReviewRun) => void;
  forges?: GitForgeAccount[];
}) {
  const { reviewer, onPatch } = props;
  const [tab, setTab] = useState<CardTab | null>(null);
  const [focusField, setFocusField] = useState<ReviewerMissing | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [checked, setChecked] = useState(false);

  async function runNow() {
    setChecking(true);
    setCheckError(null);
    setChecked(false);
    try {
      if (!(await props.onPersist())) throw new Error("Save the reviewer settings before running");
      await api.slackReviewerRun(reviewer.id);
      setChecked(true);
    } catch (err) {
      setCheckError(err instanceof Error ? err.message : "Could not run the reviewer");
    } finally {
      await props.onRunCheck();
      setChecking(false);
    }
  }

  const channel = props.channels.find((row) => row.id === reviewer.channelId);
  const channelLabel = reviewer.channelId
    ? channel
      ? `#${channel.name}`
      : reviewer.channelId
    : "No channel yet";
  const preview = previewReviewerModel(reviewer, props.providers, props.slackAccount);
  // Preview text only: with no usable key yet, show the model this reviewer would likely use.
  const sampleFallback = promptProviders(props.providers)[0];
  const sampleModel = {
    model: preview?.model ?? (reviewer.model || sampleFallback?.defaultModel || "model"),
    provider: preview?.provider.name ?? sampleFallback?.name ?? "provider",
  };
  const modelProviders = useMemo(() => promptProviders(props.providers), [props.providers]);
  const cliLimit = cliPromptCharLimit(
    typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent) ? "win32" : "posix",
  );
  const pinned = Boolean(reviewer.providerId);
  const forgeLabel = FORGE_MODE_OPTIONS.find((row) => row.value === reviewer.forgeMode)?.label;
  // Setup has to be complete before the reviewer can watch; until then the switch shows off and
  // the saved `enabled` value is left alone, so it starts as soon as the gap is filled.
  const missing: ReviewerMissing | undefined = !reviewer.channelId
    ? "channel"
    : !preview
      ? "model"
      : undefined;
  const on = reviewer.enabled && !missing;
  // Opens on Setup while something is missing, on Overview once the reviewer can run.
  const activeTab: CardTab = tab ?? (missing ? "setup" : "overview");
  const myRuns = useMemo(
    () => props.runs.filter((run) => run.reviewerId === reviewer.id).slice(0, RECENT_RUNS_ON_CARD),
    [props.runs, reviewer.id],
  );

  // "Needs a channel / model" jumps to the field: open the card on Setup, then focus it.
  useEffect(() => {
    if (!focusField || !props.expanded || activeTab !== "setup") return;
    const target = bodyRef.current?.querySelector<HTMLElement>(
      `[data-focus-field="${focusField}"]`,
    );
    if (!target) return;
    target.scrollIntoView?.({ block: "center", behavior: "smooth" });
    target
      .querySelector<HTMLElement>("input, textarea, select, button, [tabindex]")
      ?.focus({ preventScroll: true });
    setFocusField(null);
  }, [focusField, props.expanded, activeTab]);

  function fixMissing() {
    if (!missing) return;
    setTab("setup");
    setFocusField(missing);
    if (!props.expanded) props.onToggleExpand();
  }

  // A reviewer that hasn't reviewed anything yet gets the preview first on Setup.
  const fresh = !myRuns.length && !props.stats?.reviews;
  const recentPreview = (
    <SlackReviewerRecentPreview
      reviewer={reviewer}
      prominent={fresh}
      on={on}
      missing={missing}
      onPersist={props.onPersist}
      onTurnOn={() => (missing ? fixMissing() : onPatch({ enabled: true }))}
    />
  );

  const channelOptions: SelectOption[] = [
    { value: "", label: "Choose a channel" },
    ...props.channels
      .map((row) => ({
        value: row.id,
        label: `${row.kind === "private" ? "🔒 " : "#"}${row.name}`,
      }))
      .sort((a, b) => a.label.localeCompare(b.label)),
    ...(reviewer.channelId && !channel
      ? [{ value: reviewer.channelId, label: reviewer.channelId }]
      : []),
  ];

  return (
    <div
      className={`provider-card slack-reviewer-card ${props.expanded ? "open" : ""} ${on ? "on" : ""}`}
      data-testid={`slack-reviewer-${reviewer.id}`}
    >
      <div className="provider-card-head">
        <button
          type="button"
          className="provider-card-summary"
          aria-expanded={props.expanded}
          onClick={props.onToggleExpand}
        >
          <span className={`provider-dot ${on ? "on" : ""}`} />
          <span className="provider-card-copy">
            <strong>{reviewer.name || "PR reviewer"}</strong>
            <span className="meta">
              {[
                channelLabel,
                preview ? preview.model : "No model",
                forgeLabel,
                reviewer.unlimitedTokens ? "No token limits" : undefined,
                props.feedback && (props.feedback.up || props.feedback.down)
                  ? `👍 ${props.feedback.up} · 👎 ${props.feedback.down}`
                  : undefined,
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </span>
        </button>
        <SettingsSwitch
          on={on}
          disabled={Boolean(missing)}
          label={`${reviewer.name || "PR reviewer"} enabled`}
          testId={`slack-reviewer-enabled-${reviewer.id}`}
          onChange={(enabled) => onPatch({ enabled })}
        />
        {missing ? (
          <button
            type="button"
            className="provider-card-state slack-reviewer-state warn slack-reviewer-state-fix"
            data-testid={`slack-reviewer-state-${reviewer.id}`}
            title={missing === "channel" ? "Choose a Slack channel" : "Choose a model"}
            onClick={fixMissing}
          >
            {missing === "channel" ? "Needs a channel" : "Needs a model"}
          </button>
        ) : on && slackReviewerPausedUntil(reviewer, Date.now()) !== undefined ? (
          // Paused from Slack (`@Locus pause`): until when, and Resume.
          <SlackReviewerPausedState reviewer={reviewer} onPatch={onPatch} />
        ) : (
          <span
            className="provider-card-state slack-reviewer-state"
            data-testid={`slack-reviewer-state-${reviewer.id}`}
          >
            {reviewer.enabled ? "Watching" : "Off"}
          </span>
        )}
        <BusyButton
          className="btn small"
          busy={checking}
          busyLabel="Checking…"
          disabled={!on}
          title="Check this reviewer's configured sources now"
          data-testid={`slack-reviewer-run-now-${reviewer.id}`}
          onClick={() => void runNow()}
        >
          Run now
        </BusyButton>
        <button
          type="button"
          className="provider-card-chevron"
          aria-label={props.expanded ? `Collapse ${reviewer.name}` : `Expand ${reviewer.name}`}
          onClick={props.onToggleExpand}
        >
          <IconChevron expanded={props.expanded} />
        </button>
      </div>
      {!missing ? (
        <ReviewerInsights
          reviewerId={reviewer.id}
          data={props.insight}
          on={on}
          budget={props.budget}
          onOpenChat={props.onOpenChat}
        />
      ) : null}
      {checkError || checked ? (
        <div className="provider-card-body">
          {checkError ? (
            <InlineError message={checkError} />
          ) : (
            <p className="hint" role="status">
              Check complete. Any reviews will appear in Activity.
            </p>
          )}
        </div>
      ) : null}
      {props.expanded ? (
        <div className="provider-card-body slack-reviewer-body" ref={bodyRef}>
          <div
            className="slack-reviewer-tabs"
            role="tablist"
            aria-label={`${reviewer.name || "PR reviewer"} sections`}
          >
            {CARD_TABS.map(([id, label]) => (
              <button
                key={id}
                type="button"
                role="tab"
                id={`reviewer-tab-${reviewer.id}-${id}`}
                aria-selected={activeTab === id}
                aria-controls={`reviewer-panel-${reviewer.id}-${id}`}
                tabIndex={activeTab === id ? 0 : -1}
                className="slack-reviewer-tab"
                data-testid={`slack-reviewer-tab-${id}-${reviewer.id}`}
                onClick={() => setTab(id)}
                onKeyDown={(e) => {
                  const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
                  if (!step) return;
                  e.preventDefault();
                  const at = CARD_TABS.findIndex(([key]) => key === activeTab);
                  const next = CARD_TABS[(at + step + CARD_TABS.length) % CARD_TABS.length]![0];
                  setTab(next);
                  document.getElementById(`reviewer-tab-${reviewer.id}-${next}`)?.focus();
                }}
              >
                {label}
                {id === "setup" && missing ? (
                  <span className="slack-reviewer-tab-dot" aria-label="needs attention" />
                ) : null}
              </button>
            ))}
          </div>

          <CardPanel reviewerId={reviewer.id} id="overview" active={activeTab}>
            <h4 className="slack-reviewer-section">Recent reviews</h4>
            {myRuns.length ? (
              <ul
                className="slack-reviewer-runs"
                data-testid={`slack-reviewer-recent-${reviewer.id}`}
              >
                {myRuns.map((run) => (
                  <SlackReviewRunRow
                    key={`${run.pr}-${run.at}`}
                    run={run}
                    onOpenChat={props.onOpenChat}
                    onView={props.onView}
                  />
                ))}
              </ul>
            ) : (
              <p className="hint">
                No reviews yet. Post a PR link in the channel, use Run now, or preview it on recent
                PRs in Setup.
              </p>
            )}

            <SlackReviewerSlackChanges reviewerId={reviewer.id} changes={props.slackChanges} />

            <SlackReviewerHealth reviewer={reviewer} onPersist={props.onPersist} />

            <SlackReviewerAccuracy
              reviewerId={reviewer.id}
              stats={props.stats}
              reviewer={reviewer}
              onPatch={onPatch}
              onPersist={props.onPersist}
            />
          </CardPanel>

          <CardPanel reviewerId={reviewer.id} id="setup" active={activeTab}>
            {fresh ? recentPreview : null}
            <div className="grid-2">
              <div className="field">
                <label htmlFor={`reviewer-name-${reviewer.id}`}>Name</label>
                <input
                  id={`reviewer-name-${reviewer.id}`}
                  value={reviewer.name}
                  onChange={(e) => onPatch({ name: e.target.value })}
                />
              </div>
              <div className="field" data-focus-field="channel">
                <label>Slack channel</label>
                {props.channels.length ? (
                  <Select
                    ariaLabel="Slack channel"
                    testId={`slack-reviewer-channel-${reviewer.id}`}
                    value={reviewer.channelId}
                    options={channelOptions}
                    onChange={(channelId) => onPatch({ channelId })}
                  />
                ) : (
                  <input
                    value={reviewer.channelId}
                    placeholder="C0123456789"
                    spellCheck={false}
                    data-testid={`slack-reviewer-channel-${reviewer.id}`}
                    onChange={(e) => onPatch({ channelId: e.target.value.trim() })}
                  />
                )}
                <span className="hint">
                  Top-level posts only. If Slack has a channel allowlist, the channel must be on it.
                </span>
              </div>
            </div>

            <h4 className="slack-reviewer-section">Model</h4>
            <div data-focus-field="model">
              <SettingsToggleRow
                label="Use a specific model"
                hint={
                  pinned
                    ? "This reviewer always uses the model below."
                    : preview
                      ? `Uses ${preview.provider.name} · ${preview.model} (${preview.source === "slack" ? "Slack default" : "first enabled API provider"}).`
                      : "No enabled API provider with a key. Add one in Providers, or pick a CLI agent."
                }
                on={pinned}
                testId={`slack-reviewer-pin-model-${reviewer.id}`}
                onChange={(next) => {
                  if (!next) {
                    onPatch((row) => {
                      const { providerId: _p, model: _m, ...rest } = row;
                      return rest;
                    });
                    return;
                  }
                  const start =
                    preview ??
                    (modelProviders[0]
                      ? { provider: modelProviders[0], model: modelProviders[0].defaultModel }
                      : undefined);
                  if (start) onPatch({ providerId: start.provider.id, model: start.model });
                }}
              />
              {pinned ? (
                <ModelPicker
                  providers={modelProviders}
                  providerId={reviewer.providerId ?? ""}
                  model={reviewer.model ?? ""}
                  showCosts={!preview?.cli}
                  onChange={({ providerId, model }) => onPatch({ providerId, model })}
                />
              ) : null}
            </div>
            {preview?.cli ? (
              <div
                className="slack-reviewer-callout slack-reviewer-cli-warning"
                role="note"
                data-testid={`slack-reviewer-cli-warning-${reviewer.id}`}
              >
                <p>
                  <strong>{preview.provider.name} is a CLI agent with its own tools.</strong> It
                  runs on this machine, once per review, in{" "}
                  {reviewer.cloneRepo ? "a clone of the PR" : "an empty scratch folder"}, inside a
                  sandbox: your home folder is hidden apart from the CLI&apos;s own login, so SSH
                  keys, cloud credentials and other tokens there are out of reach, and so are Locus
                  config and services on this machine&apos;s loopback. Without a sandbox (Linux
                  needs bubblewrap and passt) the review fails instead. PR descriptions and diffs
                  are written by PR authors, and the CLI still has internet access and can read the
                  clone and files outside your home folder: a malicious PR could tell it to send
                  what it reads elsewhere or put it in the review posted to the PR and Slack. Prefer
                  CLI agents for repos where you trust everyone who can open a pull request.
                </p>
              </div>
            ) : (
              <p className="hint">
                API providers answer with no tools. You can also pick a CLI agent (Claude Code,
                Codex, Cursor CLI, Kiro, or a custom CLI). Cursor Cloud can&apos;t run reviews.
              </p>
            )}

            <h4 className="slack-reviewer-section">Review prompt</h4>
            <div className="field">
              <label htmlFor={`reviewer-prompt-${reviewer.id}`}>What should it look for?</label>
              <textarea
                id={`reviewer-prompt-${reviewer.id}`}
                rows={6}
                value={reviewer.prompt}
                maxLength={SLACK_REVIEWER_PROMPT_MAX}
                placeholder={SLACK_REVIEWER_PROMPT_PLACEHOLDER}
                data-testid={`slack-reviewer-prompt-${reviewer.id}`}
                onChange={(e) => onPatch({ prompt: e.target.value })}
              />
              <span className="hint">
                Added after a fixed output contract (JSON findings with severity and line). Keep it
                stable: the same prompt is cached across reviews.{" "}
                {reviewer.prompt.length.toLocaleString("en-US")} /{" "}
                {SLACK_REVIEWER_PROMPT_MAX.toLocaleString("en-US")}
              </span>
              {preview?.cli && reviewer.prompt.length > cliLimit / 2 ? (
                <p
                  className="hint warn-text"
                  data-testid={`slack-reviewer-prompt-cli-warning-${reviewer.id}`}
                >
                  {preview.provider.name} gets the prompt on the command line, which allows about{" "}
                  {cliLimit.toLocaleString("en-US")} characters here. This prompt uses over half of
                  that, leaving little room for the diff, and very long prompts make reviews fail.
                  Shorten it or use an API provider.
                </p>
              ) : null}
            </div>
            <ReviewerSkills
              reviewer={reviewer}
              skills={props.skills}
              onPrompt={(prompt) => onPatch({ prompt })}
            />
            <SlackReviewerPersonaFields reviewer={reviewer} onPatch={onPatch} />

            <TestReview reviewer={reviewer} onPersist={props.onPersist} onRan={props.onRan} />
            {fresh ? null : recentPreview}
            <SlackReviewerPresetPicker reviewer={reviewer} onPatch={onPatch} />
          </CardPanel>

          <CardPanel reviewerId={reviewer.id} id="behaviour" active={activeTab}>
            <SlackReviewerPostingSection
              reviewer={reviewer}
              canPostAsBot={props.canPostAsBot}
              onPatch={onPatch}
            />
            <SlackReviewerTriggersSection
              reviewer={reviewer}
              modelProviders={modelProviders}
              members={props.members}
              onPatch={onPatch}
            />
            <SlackReviewerPerRepoSection
              reviewer={reviewer}
              modelProviders={modelProviders}
              onPatch={onPatch}
            />
            <SlackReviewerContextSection reviewer={reviewer} onPatch={onPatch} />
            <SlackReviewerThreadSection
              reviewer={reviewer}
              forges={props.forges}
              preview={preview}
              onPatch={onPatch}
            />

            <SlackReviewerPreviewSection
              reviewer={reviewer}
              sampleModel={sampleModel}
              me={props.me}
            />

            <SlackReviewerStatusSection
              reviewer={reviewer}
              sampleModel={sampleModel}
              onPatch={onPatch}
            />

            <SlackReviewerDigestFields
              reviewer={reviewer}
              onPatch={onPatch}
              onPersist={props.onPersist}
            />
          </CardPanel>

          <CardPanel reviewerId={reviewer.id} id="advanced" active={activeTab}>
            <SlackReviewerExecutionSection
              reviewer={reviewer}
              modelProviders={modelProviders}
              preview={preview}
              onPatch={onPatch}
            />
            <SlackReviewerBudgetSection
              reviewer={reviewer}
              preview={preview}
              cliLimit={cliLimit}
              onPatch={onPatch}
            />

            <SlackReviewerShadows
              reviewer={reviewer}
              providers={modelProviders}
              onPatch={onPatch}
              onPersist={props.onPersist}
            />

            <SlackReviewerBenchmark
              reviewer={reviewer}
              providers={modelProviders}
              onPatch={onPatch}
              onPersist={props.onPersist}
            />

            <div className="slack-reviewer-actions">
              <button type="button" className="btn small danger" onClick={props.onRemove}>
                Remove reviewer
              </button>
            </div>
          </CardPanel>
        </div>
      ) : null}
    </div>
  );
}

function ReviewerSkills(props: {
  reviewer: SlackReviewer;
  skills: AgentSkill[];
  onPrompt: (prompt: string) => void;
}) {
  const available = enabledSkills(props.skills);
  const { used, unknown } = resolveSlackReviewerSkills(props.reviewer.prompt, props.skills);
  const usedNames = new Set(used.map((row) => row.name));
  const tokens = estimateTokens(used.map((row) => row.body).join("\n\n"));
  return (
    <div
      className="field slack-reviewer-skills"
      data-testid={`slack-reviewer-skills-${props.reviewer.id}`}
    >
      <label>Skills</label>
      {available.length ? (
        <div className="slack-reviewer-skill-chips" role="group" aria-label="Skills">
          {available.map((skill) => {
            const on = usedNames.has(skill.name);
            return (
              <button
                key={skill.id}
                type="button"
                className={`btn small ghost${on ? " on" : ""}`}
                aria-pressed={on}
                title={skill.hint || skill.title}
                data-testid={`slack-reviewer-skill-${skill.name}`}
                onClick={() =>
                  props.onPrompt(toggleSkillRef(props.reviewer.prompt, skill.name, !on))
                }
              >
                /{skill.name}
              </button>
            );
          })}
        </div>
      ) : null}
      <span className="hint" data-testid={`slack-reviewer-skills-summary-${props.reviewer.id}`}>
        {available.length === 0
          ? "No skills yet. Add them in Settings → Skills, then name them in the prompt as /name."
          : used.length
            ? `Sends ${used.length === 1 ? "1 skill" : `${used.length} skills`} with every review (~${tokens.toLocaleString("en-US")} tokens): ${used.map((row) => `/${row.name}`).join(", ")}.`
            : "Name a skill in the prompt as /name, or click one, to send its instructions with every review. Only named skills are sent."}
      </span>
      {unknown.length ? (
        <span
          className="hint warn-text"
          data-testid={`slack-reviewer-skills-unknown-${props.reviewer.id}`}
        >
          No enabled skill named {unknown.map((name) => `/${name}`).join(", ")}. That text is sent
          as written.
        </span>
      ) : null}
    </div>
  );
}

function TestReview(props: {
  reviewer: SlackReviewer;
  onPersist: () => Promise<boolean>;
  onRan: (run: SlackReviewRun) => void;
}) {
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [run, setRun] = useState<SlackReviewRun | null>(null);
  const [dryRun, setDryRun] = useState(true);
  const [fullRereview, setFullRereview] = useState(false);
  const forgeNote = dryRun
    ? "Reviews the full PR diff without posting to the PR or Slack or recording a review."
    : props.reviewer.forgeMode === "none"
      ? "Nothing is posted to the PR or Slack."
      : "The review is posted to the PR. Nothing is posted to Slack.";
  return (
    <div className="slack-reviewer-test">
      <h4 className="slack-reviewer-section">Try it</h4>
      <div className="slack-reviewer-test-row">
        <input
          value={url}
          placeholder="https://github.com/acme/api/pull/482"
          spellCheck={false}
          aria-label="Pull request URL"
          data-testid={`slack-reviewer-test-url-${props.reviewer.id}`}
          onChange={(e) => setUrl(e.target.value)}
        />
        <BusyButton
          className="btn small"
          busy={busy}
          busyLabel="Reviewing…"
          disabled={!url.trim()}
          data-testid={`slack-reviewer-test-run-${props.reviewer.id}`}
          onClick={() => {
            void (async () => {
              setBusy(true);
              setError(null);
              setRun(null);
              try {
                if (!(await props.onPersist()))
                  throw new Error("Save the reviewer settings before running a review");
                const result = await api.slackReviewerReview(
                  props.reviewer.id,
                  url.trim(),
                  undefined,
                  { dryRun, ...(!dryRun && fullRereview ? { fullRereview: true } : {}) },
                );
                setRun(result);
                props.onRan(result);
              } catch (err) {
                setError(err instanceof Error ? err.message : "Review failed");
              } finally {
                setBusy(false);
              }
            })();
          }}
        >
          Review now
        </BusyButton>
      </div>
      <SettingsToggleRow
        label="Dry run"
        hint="Show the findings here instead of posting a review to the PR."
        on={dryRun}
        testId={`slack-reviewer-test-dry-${props.reviewer.id}`}
        onChange={setDryRun}
      />
      {!dryRun ? (
        <SettingsToggleRow
          label="Force full re-review"
          hint="Review the full PR diff, even if the latest commit has already been reviewed."
          on={fullRereview}
          testId={`slack-reviewer-test-full-${props.reviewer.id}`}
          onChange={setFullRereview}
        />
      ) : null}
      <p className="hint">Uses this reviewer&apos;s saved settings. {forgeNote}</p>
      {error ? <InlineError message={error} /> : null}
      {run ? (
        <ul
          className="slack-reviewer-runs"
          data-testid={`slack-reviewer-test-result-${props.reviewer.id}`}
        >
          <SlackReviewRunRow run={run} />
        </ul>
      ) : null}
      {run?.dryRun ? (
        <div
          className="slack-reviewer-dry-findings"
          data-testid={`slack-reviewer-test-findings-${props.reviewer.id}`}
        >
          {run.summary ? <p>{run.summary}</p> : null}
          {run.findings?.length ? (
            <ol>
              {run.findings.map((row) => (
                <li key={row.id ?? `${row.path}:${row.line}`}>
                  <strong>{row.severity}</strong>{" "}
                  {slackFindingTags(row).length ? (
                    <span className="hint">{slackFindingTags(row).join(", ")} </span>
                  ) : null}
                  <code>{slackFindingWhere(row)}</code> {row.body}
                  {row.suggestion !== undefined ? (
                    <pre className="slack-reviewer-suggestion">{row.suggestion}</pre>
                  ) : null}
                </li>
              ))}
            </ol>
          ) : (
            <p className="hint">No findings.</p>
          )}
        </div>
      ) : null}
    </div>
  );
}
