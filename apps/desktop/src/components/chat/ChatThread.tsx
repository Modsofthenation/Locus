import { handleCodeBlock } from "@/lib/codeBlockActions";
import { MessageMeta, ResponseTools } from "./ChatActivity";
import { MessageOptions, Suggestions, SearchContext } from "./ConversationControls";
import { followups } from "@/lib/conversation";
import { chatSearchParts } from "@/lib/chatFind";
import { HighlightQuery } from "@/lib/queryMark";
import {
  memo,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
  type UIEvent,
} from "react";
import {
  mirrorsPlan,
  formatCompactNotice,
  formatWaitElapsed,
  guestLabel,
  isGuestStartNote,
  isHiddenChatMessage,
  isProjectSession,
  isRepoBoundNote,
  operatorVisibleText,
  sessionAvatarAccessory,
  sessionAvatarId,
  sessionAvatarPose,
  sessionDisplayName,
  summarizeLogBlob,
  thinkingTraceText,
  turnToolCalls,
  type AgentSession,
  type ChatCluster,
  type ChatMessage,
  type CloneProgress,
  type ImageBuildProgress,
  type BootProgress,
  type SubagentLive,
  type TeamEventKind,
  type TeamSpeaker,
  type ToolCall,
} from "@locus/shared";
import { leftoverAttachChips } from "@/lib/composerPaste";
import { ReplySource, ReplyActions } from "./ReplyActions";
import { useChatStreaming } from "./useChatStreaming";
import { formatMarkdown, splitStreamingMarkdown } from "@/lib/markdown";
import { isStuckToBottom, pinThreadToLatest } from "@/lib/threadScroll";
import {
  listPreserveScrollTop,
  listSizePrefix,
  listWindowFromSizes,
  sameListWindow,
  shouldUpdateListWindow,
  type ListWindow,
} from "@/lib/listWindow";
import { TurnDiffChip } from "./ArtifactDrawer";
import { TurnOutcomeCard } from "./TurnOutcomeCard";
import type { TurnOutcome } from "@/lib/turnOutcome";
import { ExpandableLog } from "./ExpandableLog";
import { ShotCard, ToolActivity } from "./ChatToolActivity";
import { SubagentFold } from "./SubagentCard";
import { screenshotSrc } from "./GuestTimeline";
import { IconCopy } from "@/components/layout/Icons";
import { Mascot } from "@/components/layout/Mascot";
import { PersonaAvatar } from "@/components/layout/PersonaAvatar";
import { CloneProgressCard, ImageBuildCard } from "./CloneProgressCard";
import { BootStepsCard } from "./BootStepsCard";
import { ThinkingTrace } from "./ThinkingTrace";
import { TurnErrorCard } from "./TurnErrorCard";
import { classifyTurnError } from "@/lib/turnError";
import type { SettingsTab } from "@/lib/settingsNav";
import { ChatScrollIndicator } from "./ChatScrollIndicator";
import { chatTurnMarks } from "@/lib/chatScrollIndicator";
import { NewMessagesDivider } from "./NewMessagesDivider";
import { TaskListCard } from "./TaskListCard";
import { SubscriptionCard } from "./SubscriptionCard";
import "./chat-ux.css";

const TEAM_EVENT_LABELS: Record<TeamEventKind, string> = {
  spawn: "Spawned",
  join: "Joined",
  handoff: "Handoff",
  blocked: "Blocked",
  done: "Done",
  needs_you: "Needs you",
  address: "Addressed",
};

const EMPTY_MESSAGES: ChatMessage[] = [];

type ChatWho = {
  name: string;
  speaker?: Pick<
    TeamSpeaker,
    "avatarId" | "avatarPose" | "avatarAccessory" | "avatarAccent" | "sessionId"
  >;
};

const WHO_YOU: ChatWho = { name: "You" };
const WHO_LOCUS: ChatWho = { name: "Locus" };
const WHO_AGENT: ChatWho = { name: "Agent" };

/** Prefer a running teammate, then the live team name, then the session identity. */
function swarmChatWho(input: {
  session: AgentSession;
  teamName?: string;
  members: AgentSession[];
  speaker?: TeamSpeaker;
  preferRunning?: boolean;
}): ChatWho {
  if (input.speaker) {
    const live =
      input.members.find((row) => row.id === input.speaker!.sessionId) ??
      (input.session.id === input.speaker.sessionId ? input.session : undefined);
    if (live) {
      const name =
        isProjectSession(live) && input.teamName?.trim()
          ? input.teamName.trim()
          : sessionDisplayName(live);
      return {
        name,
        speaker: {
          sessionId: live.id,
          avatarId: sessionAvatarId(live),
          avatarPose: sessionAvatarPose(live),
          avatarAccessory: sessionAvatarAccessory(live),
          avatarAccent: live.persona?.avatarAccent,
        },
      };
    }
    return { name: input.speaker.displayName, speaker: input.speaker };
  }
  if (input.preferRunning) {
    const running = input.members.filter(
      (row) => row.status === "running" || row.status === "provisioning",
    );
    if (running.length === 1) {
      const live = running[0]!;
      return {
        name: sessionDisplayName(live),
        speaker: {
          sessionId: live.id,
          avatarId: sessionAvatarId(live),
          avatarPose: sessionAvatarPose(live),
          avatarAccessory: sessionAvatarAccessory(live),
          avatarAccent: live.persona?.avatarAccent,
        },
      };
    }
    if (running.length > 1) {
      return { name: running.map((row) => sessionDisplayName(row)).join(" · ") };
    }
  }
  if (isProjectSession(input.session) && input.teamName?.trim()) {
    return { name: input.teamName.trim() };
  }
  return { name: sessionDisplayName(input.session) };
}

export function isBlankAssistant(message: ChatMessage): boolean {
  return (
    message.role === "assistant" &&
    !message.content.trim() &&
    !message.toolCalls?.length &&
    !message.attachments?.length &&
    !message.screenshotBase64 &&
    !message.screenshotName &&
    !message.artifactName &&
    !message.recordingName
  );
}

export function hasOpenTool(messages: ChatMessage[]): boolean {
  let lastUser = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === "user") {
      lastUser = i;
      break;
    }
  }
  return messages
    .slice(lastUser + 1)
    .some((message) => message.toolCalls?.some((call) => !call.finishedAt));
}

const TURN_START_MAX_AGE_MS = 12 * 60 * 60 * 1000;

/**
 * Turn start in ms: the ISO stamp when it is sane (not in the future, not hours stale from a
 * restored session), else now.
 */
export function turnStartMs(startedAt: string | undefined, now = Date.now()): number {
  const at = startedAt ? Date.parse(startedAt) : NaN;
  return Number.isFinite(at) && at <= now && now - at < TURN_START_MAX_AGE_MS ? at : now;
}

/** Seconds since the turn started; survives remounts because it counts from `startedAt`. */
function useTurnElapsed(active: boolean, resetKey: string, startedAt?: string): number {
  const [elapsed, setElapsed] = useState(() =>
    active ? Math.floor((Date.now() - turnStartMs(startedAt)) / 1000) : 0,
  );
  useEffect(() => {
    if (!active) {
      setElapsed(0);
      return;
    }
    const started = turnStartMs(startedAt);
    const tick = () => setElapsed(Math.floor((Date.now() - started) / 1000));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [active, resetKey, startedAt]);
  return elapsed;
}

function WorkingIndicator({
  label,
  thought,
  ticking = false,
  resetKey = "",
  startedAt,
}: {
  label: string;
  thought?: string;
  ticking?: boolean;
  resetKey?: string;
  /** ISO time the turn started (latest user message), so remounts keep counting. */
  startedAt?: string;
}) {
  const elapsedSec = useTurnElapsed(ticking, resetKey, startedAt);
  const elapsed = elapsedSec >= 3 ? formatWaitElapsed(elapsedSec) : "";
  // Not a live region: the timer and thought text change constantly. ChatPane announces
  // state changes (working, waiting for approval, done) in its own status region.
  return (
    <div className="bubble working" data-testid="agent-working">
      <Mascot pose="think" size={28} />
      <div className="working-copy">
        <span className="working-line">
          <span className="working-dots" aria-hidden="true">
            <span />
            <span />
            <span />
          </span>
          {label}
          {elapsed ? (
            <span className="working-elapsed" data-testid="agent-wait-elapsed" aria-hidden="true">
              {" "}
              · {elapsed}
            </span>
          ) : null}
        </span>
        {thought ? (
          <span className="working-thought" data-testid="agent-thinking" aria-hidden="true">
            {thought}
          </span>
        ) : null}
      </div>
    </div>
  );
}

function SystemOrMarkdown(props: {
  createdAt: string;
  role: string;
  content: string;
  liveWait?: boolean;
  streaming?: boolean;
  /** Offer Retry / Switch model / Settings on a recognised provider error. */
  errorActions?: TurnErrorActions;
}) {
  const turnError = useMemo(
    () => (props.role === "system" && !props.liveWait ? classifyTurnError(props.content) : null),
    [props.role, props.liveWait, props.content],
  );
  if (turnError) {
    return (
      <TurnErrorCard
        createdAt={props.createdAt}
        info={turnError}
        raw={props.content}
        onRetry={props.errorActions?.onRetry}
        onSwitchModel={props.errorActions?.onSwitchModel}
        onOpenSettings={props.errorActions?.onOpenSettings}
      />
    );
  }
  if (props.role === "system" && summarizeLogBlob(props.content).detail) {
    return <ExpandableLog text={props.content} />;
  }
  if (props.role === "system" && isRepoBoundNote(props.content)) {
    return (
      <div className="bubble repo-bound-notice" data-testid="repo-bound-notice" role="status">
        {props.content}
      </div>
    );
  }
  if (props.liveWait) {
    return (
      <div className="bubble is-live-wait" data-testid="guest-start-note">
        <span className="working-dots" aria-hidden="true">
          <span />
          <span />
          <span />
        </span>
        {props.content}
      </div>
    );
  }
  return <MarkdownBubble content={props.content} streaming={props.streaming} />;
}

function copyCodeBlock(event: ReactMouseEvent<HTMLDivElement>) {
  const tableButton = (event.target as HTMLElement | null)?.closest(".md-table-expand");
  if (tableButton) {
    const expanded =
      tableButton.closest(".md-table-wrap")?.classList.toggle("is-expanded") ?? false;
    tableButton.textContent = expanded ? "Fit table" : "Expand table";
    tableButton.setAttribute("aria-expanded", String(expanded));
    return;
  }
  handleCodeBlock(event.target);
}

/** One finished block of a streaming reply: rendered once, its DOM (and selection) kept. */
const MarkdownSegment = memo(function MarkdownSegment({ text }: { text: string }) {
  return (
    <div
      className="md-seg"
      dangerouslySetInnerHTML={{ __html: formatMarkdown(text, { cache: false }) }}
    />
  );
});

export const MarkdownBubble = memo(function MarkdownBubble({
  content,
  streaming = false,
}: {
  content: string;
  streaming?: boolean;
}) {
  const displayed = useChatStreaming(content, streaming);
  if (streaming) {
    // Only the block still being written re-renders on each frame.
    const { blocks, tail } = splitStreamingMarkdown(displayed);
    return (
      <div className="bubble md-bubble" data-streaming="true" onClick={copyCodeBlock}>
        {blocks.map((block, index) => (
          <MarkdownSegment key={index} text={block} />
        ))}
        {tail ? <MarkdownSegment text={tail} /> : null}
      </div>
    );
  }
  return (
    <div
      className="bubble md-bubble"
      dangerouslySetInnerHTML={{ __html: formatMarkdown(content) }}
      onClick={copyCodeBlock}
    />
  );
});

type TurnErrorActions = {
  onRetry?: () => void;
  onSwitchModel?: () => void;
  onOpenSettings?: (tab: SettingsTab) => void;
};

type TurnDiff = { checkpointId: string; fileCount: number; path?: string; line?: number };

/** Speaker identity for label runs: tool rows belong to the assistant that called them. */
function speakerKey(message: ChatMessage): string {
  const role = message.role === "tool" ? "assistant" : message.role;
  return `${role}:${message.speaker?.displayName ?? ""}`;
}

/**
 * Same speaker as the previous painted row, so the "Agent" / "You" label is not
 * repeated. Compact notices, team events and steers always keep their label.
 */
export function continuesSpeakerRun(prev: ChatMessage | undefined, message: ChatMessage): boolean {
  if (!prev || message.compact || prev.compact) return false;
  if (message.teamEvent || message.steer) return false;
  return speakerKey(prev) === speakerKey(message);
}

type ThreadRowProps = {
  message: ChatMessage;
  tools: ChatMessage[];
  sessionId: string;
  subagents?: SubagentLive[];
  viewing: boolean;
  thoughtTraces: boolean;
  /** Speaker label for this row (precomputed; swarm rows resolve teammates). */
  who: ChatWho;
  day?: string;
  showNew: boolean;
  continued: boolean;
  findHit: boolean;
  findActive: boolean;
  pending: boolean;
  /** This blank assistant row hosts the live working indicator. */
  working: boolean;
  workingLabel?: string;
  thinkingSnippet?: string;
  turnStartedAt?: string;
  streaming: boolean;
  liveWait: boolean;
  canEditRetry: boolean;
  /** Last reply of a finished turn: offer Regenerate (same as Retry). */
  canRegenerate: boolean;
  /** Latest failure of the finished turn: its error card gets actions. */
  errorActions?: TurnErrorActions;
  cloneProgress?: CloneProgress;
  imageProgress?: ImageBuildProgress;
  turnDiff?: TurnDiff;
  turnOutcome?: TurnOutcome;
  turnUsageText?: string;
  onOpenPath: (path: string, line?: number) => void;
  onOpenSubagent: (agent: SubagentLive) => void;
  onEditLast: () => void;
  onRetryLast: () => void;
  onCopyText: (value: string) => void;
  onContinue?: () => void;
  onUndoTurn?: (checkpointId: string) => void;
  onMergeWorktree?: () => Promise<void>;
};

const EMPTY_CALLS: ToolCall[] = [];
/** Tool calls per (message, tools) pair, so memo(ToolActivity) sees the same array. */
const callsCache = new WeakMap<ChatMessage, { tools: ChatMessage[]; calls: ToolCall[] }>();

export function rowToolCalls(message: ChatMessage, tools: ChatMessage[]): ToolCall[] {
  if (message.role !== "assistant" && message.role !== "tool") return EMPTY_CALLS;
  const hit = callsCache.get(message);
  if (hit && hit.tools === tools) return hit.calls;
  const calls = turnToolCalls(message, tools);
  const stable = calls.length ? calls : EMPTY_CALLS;
  callsCache.set(message, { tools, calls: stable });
  return stable;
}

function sameShallow(a: object | undefined, b: object | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const ak = Object.keys(a) as (keyof typeof a)[];
  const bk = Object.keys(b);
  if (ak.length !== bk.length) return false;
  return ak.every((key) => a[key] === b[key]);
}

function sameWho(a: ChatWho, b: ChatWho): boolean {
  return a.name === b.name && sameShallow(a.speaker, b.speaker);
}

function sameRowProps(prev: ThreadRowProps, next: ThreadRowProps): boolean {
  for (const key of Object.keys(next) as (keyof ThreadRowProps)[]) {
    if (prev[key] === next[key]) continue;
    if (key === "who") {
      if (sameWho(prev.who, next.who)) continue;
      return false;
    }
    if (key === "turnDiff") {
      if (sameShallow(prev.turnDiff, next.turnDiff)) continue;
      return false;
    }
    return false;
  }
  return Object.keys(prev).length === Object.keys(next).length;
}

/** One painted chat row. Memoised so streaming tokens only re-render the row they hit. */
const ThreadRow = memo(function ThreadRow({
  message: m,
  tools,
  sessionId,
  subagents,
  viewing,
  thoughtTraces,
  who: whoInfo,
  day,
  showNew,
  continued,
  findHit,
  findActive,
  pending,
  working,
  workingLabel,
  thinkingSnippet,
  turnStartedAt,
  streaming,
  liveWait,
  canEditRetry,
  canRegenerate,
  errorActions,
  cloneProgress: cloneCard,
  imageProgress: buildCard,
  turnDiff,
  turnOutcome,
  turnUsageText,
  onOpenPath,
  onOpenSubagent,
  onEditLast,
  onRetryLast,
  onCopyText,
  onContinue,
  onUndoTurn,
  onMergeWorktree,
}: ThreadRowProps) {
  const query = useContext(SearchContext);
  const calls = rowToolCalls(m, tools);
  const visible = operatorVisibleText(m.role, m.content);
  const leftoverAttaches =
    m.role !== "tool" && m.attachments?.length
      ? leftoverAttachChips(visible || m.content, m.attachments)
      : [];
  const who = whoInfo.name;
  const teamEventLabel = m.teamEvent ? TEAM_EVENT_LABELS[m.teamEvent] : undefined;
  const copyButton = (
    <button
      type="button"
      className="btn small ghost"
      draggable
      onDragStart={(e) =>
        e.dataTransfer.setData(
          "application/x-locus-context",
          "> Reply to [" + m.id + "]\n> " + visible.replaceAll("\n", "\n> "),
        )
      }
      title="Copy"
      onClick={() => onCopyText(visible)}
    >
      <IconCopy /> Copy
    </button>
  );
  const msgActions =
    m.role === "user" && visible.trim() ? (
      <span className="msg-actions">
        {canEditRetry ? (
          <>
            <button type="button" className="btn small ghost" onClick={onEditLast}>
              Edit
            </button>
            <button type="button" className="btn small ghost" onClick={onRetryLast}>
              Retry
            </button>
          </>
        ) : null}
        {copyButton}
        {!pending && <MessageOptions message={m} visible={visible} />}
      </span>
    ) : m.role === "assistant" && visible.trim() ? (
      <span className="msg-actions">
        {canRegenerate ? (
          <button
            type="button"
            className="btn small ghost"
            title="Send your last message again for a new reply"
            onClick={onRetryLast}
          >
            Regenerate
          </button>
        ) : null}
        {copyButton}
        {!pending && <MessageOptions message={m} visible={visible} />}
      </span>
    ) : null;
  return (
    <div className="thread-row" data-thread-row={m.id}>
      {day && <div className="desk-day">{day}</div>}
      {showNew ? <NewMessagesDivider /> : null}
      <div
        className={`msg ${m.role === "tool" ? "assistant" : m.role}${m.compact ? " compact" : ""}${m.speaker ? " has-speaker" : ""}${m.teamEvent ? " team-event" : ""}${continued ? " continued" : ""}`}
        data-msg-id={m.id}
        onDoubleClick={
          m.role === "user" && canEditRetry
            ? (event) => {
                if (
                  (event.target as Element).closest(".bubble") &&
                  !(event.target as Element).closest("button,a,pre,code,input,textarea")
                )
                  onEditLast();
              }
            : undefined
        }
        data-team-event={m.teamEvent}
        data-find-hit={findHit ? "true" : undefined}
        data-find-active={findActive ? "true" : undefined}
        data-pending={pending ? "true" : undefined}
      >
        {continued && !m.compact && msgActions ? (
          // Same speaker as the row above: no repeated label, but keep Copy/Edit on hover.
          <div className="who who-continued">{msgActions}</div>
        ) : null}
        {m.compact || continued ? null : (
          <div className={`who ${working ? "working-who" : ""}`}>
            {whoInfo.speaker ? (
              <PersonaAvatar
                avatarId={whoInfo.speaker.avatarId}
                pose={whoInfo.speaker.avatarPose}
                accessory={whoInfo.speaker.avatarAccessory}
                accent={whoInfo.speaker.avatarAccent}
                size={18}
              />
            ) : m.speaker ? (
              <PersonaAvatar
                avatarId={m.speaker.avatarId}
                pose={m.speaker.avatarPose}
                accessory={m.speaker.avatarAccessory}
                accent={m.speaker.avatarAccent}
                size={18}
              />
            ) : null}
            {who}
            {!working && (m.role === "assistant" || m.role === "user") ? (
              <MessageMeta row={m} />
            ) : null}
            {teamEventLabel ? <span className="team-event-chip">{teamEventLabel}</span> : null}
            {m.steer ? (
              <span className="steer-chip">
                {pending ? "Sending guidance…" : "Guidance received"}
              </span>
            ) : null}
            {msgActions}
          </div>
        )}
        {findHit && query ? <SearchExcerpt message={m} tools={tools} query={query} /> : null}
        {working ? (
          <>
            <WorkingIndicator
              label={workingLabel ?? "Working…"}
              thought={thoughtTraces && !thinkingTraceText(m) ? thinkingSnippet : undefined}
              ticking
              resetKey={sessionId}
              startedAt={turnStartedAt}
            />
            {thoughtTraces ? <ThinkingTrace text={m.thinking ?? ""} live /> : null}
            {viewing ? null : (
              <SubagentFold
                agents={subagents?.filter((row) => row.status === "running")}
                onOpen={onOpenSubagent}
              />
            )}
          </>
        ) : m.role === "tool" ? null : buildCard ? (
          <ImageBuildCard progress={buildCard} title={m.content} />
        ) : cloneCard ? (
          <CloneProgressCard progress={cloneCard} title={m.content} />
        ) : m.compact ? (
          <div className="compact-notice" data-testid="compact-notice">
            {formatCompactNotice(m.compact)}
          </div>
        ) : (
          <>
            {thoughtTraces ? <ThinkingTrace text={m.thinking ?? ""} /> : null}
            {m.role === "user" && <ReplySource text={visible} />}
            {visible ? (
              <SystemOrMarkdown
                createdAt={m.createdAt}
                role={m.role}
                content={visible}
                liveWait={liveWait}
                streaming={streaming}
                errorActions={errorActions}
              />
            ) : null}
          </>
        )}
        {!streaming && visible && m.role === "assistant" ? (
          <>
            <ResponseTools messageId={m.id} content={visible} />
            {!calls.length && <ReplyActions messageId={m.id} text={visible} />}
          </>
        ) : null}
        {calls.length ? (
          <ToolActivity
            replyId={m.id}
            active={streaming}
            sessionId={sessionId}
            calls={calls}
            tools={tools.length ? tools : m.role === "tool" ? [m] : EMPTY_MESSAGES}
            subagents={viewing ? undefined : subagents}
            onOpenPath={onOpenPath}
            onOpenSubagent={viewing ? undefined : onOpenSubagent}
          />
        ) : null}
        {m.role !== "tool" && screenshotSrc(sessionId, m) ? (
          <ShotCard sessionId={sessionId} message={m} />
        ) : null}
        {leftoverAttaches.length ? (
          <div className="attach-chips">
            {leftoverAttaches.map((item) => (
              <span className="attach-chip" key={item.storedName || item.name}>
                {item.name}
              </span>
            ))}
          </div>
        ) : null}
        {m.role !== "tool" && m.artifactName ? (
          <a
            className="bubble-artifact"
            href={`/api/sessions/${sessionId}/artifacts/${encodeURIComponent(m.artifactName)}${m.artifactKind ? `?kind=${m.artifactKind}` : ""}`}
            target="_blank"
            rel="noreferrer"
          >
            {m.artifactName}
          </a>
        ) : null}
        {m.role !== "tool" && m.recordingName ? (
          <video
            className="bubble-recording"
            controls
            playsInline
            src={`/api/sessions/${sessionId}/recordings/${encodeURIComponent(m.recordingName)}`}
          >
            Guest recording
          </video>
        ) : null}
        {turnDiff ? (
          <TurnDiffChip
            sessionId={sessionId}
            checkpointId={turnDiff.checkpointId}
            fileCount={turnDiff.fileCount}
            path={turnDiff.path}
            line={turnDiff.line}
            onOpenPath={onOpenPath}
          />
        ) : null}
        {turnOutcome ? (
          <>
            <TurnOutcomeCard
              sessionId={sessionId}
              outcome={turnOutcome}
              onOpenPath={onOpenPath}
              onContinue={() => onContinue?.()}
              onUndo={onUndoTurn}
              usageText={turnUsageText}
              onMerge={onMergeWorktree}
            />
            <Suggestions items={followups(turnOutcome)} />
          </>
        ) : null}
      </div>
    </div>
  );
}, sameRowProps);

const CHAT_THREAD_ROW_PX = 140;

export const ChatThread = memo(function ChatThread({
  threadRef,
  onScroll,
  followLatest,
  session,
  clusters,
  messages,
  viewing,
  swarmMode,
  thoughtTraces,
  hideLifecycleIds,
  newMarkerId,
  findHits,
  findActiveId,
  turnDiffs,
  turnOutcome,
  cloneStartId,
  cloneProgress,
  buildStartId,
  imageProgress,
  bootProgress,
  onRetryBoot,
  waitingGuest,
  waitingStartNote,
  workingOnBlank,
  showTailWorking,
  workingLabel,
  thinkingSnippet,
  lastUserId,
  turning,
  outboundId,
  teamName,
  teamMembers,
  hostChat,
  docker,
  onOpenPath,
  onOpenSubagent,
  onEditLast,
  onRetryLast,
  onCopyText,
  onRemoveSubscription,
  onContinue,
  onUndoTurn,
  turnUsageText,
  onMergeWorktree,
  onSwitchModel,
  onOpenSettings,
}: {
  threadRef: RefObject<HTMLDivElement | null>;
  onScroll: (event: UIEvent<HTMLDivElement>) => void;
  followLatest: boolean;
  session: AgentSession;
  clusters: ChatCluster[];
  messages: ChatMessage[];
  viewing: SubagentLive | null;
  swarmMode: boolean;
  thoughtTraces: boolean;
  hideLifecycleIds: ReadonlySet<string>;
  newMarkerId?: string;
  findHits: string[];
  findActiveId?: string;
  turnDiffs: ReadonlyMap<string, TurnDiff>;
  /** Summary card for the latest finished turn (files, tests, next steps). */
  turnOutcome?: TurnOutcome;
  cloneStartId?: string;
  cloneProgress?: CloneProgress;
  buildStartId?: string;
  imageProgress?: ImageBuildProgress;
  /** Live or failed guest boot step list; replaces the tail spinner. */
  bootProgress?: BootProgress;
  onRetryBoot?: () => void;
  waitingGuest: boolean;
  waitingStartNote: boolean;
  workingOnBlank?: string;
  showTailWorking: boolean;
  workingLabel: string;
  thinkingSnippet: string;
  lastUserId?: string;
  turning: boolean;
  outboundId?: string;
  teamName?: string;
  teamMembers: AgentSession[];
  hostChat: boolean;
  docker: boolean;
  onOpenPath: (path: string, line?: number) => void;
  onOpenSubagent: (agent: SubagentLive) => void;
  onEditLast: () => void;
  onRetryLast: () => void;
  onCopyText: (value: string) => void;
  onRemoveSubscription: (id: string) => void;
  onContinue?: () => void;
  onUndoTurn?: (checkpointId: string) => void;
  turnUsageText?: string;
  onMergeWorktree?: () => Promise<void>;
  /** Open the composer model picker (from a failed-turn card). */
  onSwitchModel?: () => void;
  onOpenSettings?: (tab: SettingsTab) => void;
}) {
  const swarmWhoBase = { session, teamName, members: teamMembers };
  const workingWho = swarmMode
    ? swarmChatWho({ ...swarmWhoBase, preferRunning: true })
    : { name: "Agent" as string };
  const findHitSet = useMemo(() => new Set(findHits), [findHits]);
  /** clusterChatThread builds new tool arrays each pass; keep the old one when rows match. */
  const toolsRef = useRef(new Map<string, ChatMessage[]>());
  function stableTools(id: string, tools: ChatMessage[]): ChatMessage[] {
    const prev = toolsRef.current.get(id);
    if (prev && prev.length === tools.length && prev.every((row, i) => row === tools[i])) {
      return prev;
    }
    toolsRef.current.set(id, tools);
    return tools;
  }
  const heightsRef = useRef(new Map<string, number>());
  const offsetsRef = useRef<number[]>([0]);
  const [sizeTick, setSizeTick] = useState(0);
  const sizes = useMemo(
    () => clusters.map((block) => heightsRef.current.get(block.message.id) ?? CHAT_THREAD_ROW_PX),
    // sizeTick re-reads measured heights after paint; clusters identity covers new rows.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [clusters, sizeTick],
  );
  const [chatWin, setChatWin] = useState<ListWindow>(() =>
    listWindowFromSizes({
      scrollTop: 0,
      clientHeight: 0,
      sizes: clusters.map(() => CHAT_THREAD_ROW_PX),
      stickToEnd: true,
    }),
  );

  function measurePainted(el: HTMLDivElement | null): boolean {
    if (!el) return false;
    const heights = heightsRef.current;
    let changed = false;
    for (const node of el.querySelectorAll<HTMLElement>("[data-thread-row]")) {
      const id = node.getAttribute("data-thread-row");
      if (!id) continue;
      const h = Math.round(node.getBoundingClientRect().height);
      if (h <= 0) continue;
      if (heights.get(id) !== h) {
        heights.set(id, h);
        changed = true;
      }
    }
    return changed;
  }

  function syncChatWindow(el: HTMLDivElement | null, stickToEnd?: boolean) {
    if (!el) return;
    const next = listWindowFromSizes({
      scrollTop: el.scrollTop,
      clientHeight: el.clientHeight,
      sizes,
      stickToEnd: stickToEnd ?? (followLatest || isStuckToBottom(el) || el.clientHeight <= 0),
    });
    setChatWin((current) => {
      if (sameListWindow(current, next)) return current;
      if (current.start === next.start && current.end === next.end) return next;
      return shouldUpdateListWindow(current, next) ? next : current;
    });
  }

  useLayoutEffect(() => {
    toolsRef.current.clear();
    heightsRef.current.clear();
    offsetsRef.current = [0];
    setSizeTick((n) => n + 1);
    setChatWin(
      listWindowFromSizes({
        scrollTop: 0,
        clientHeight: 0,
        sizes: clusters.map(() => CHAT_THREAD_ROW_PX),
        stickToEnd: true,
      }),
    );
    // Only reset measurements when switching chats, not on every cluster append.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.id]);

  useLayoutEffect(() => {
    const el = threadRef.current;
    if (findActiveId) {
      const idx = clusters.findIndex((block) => block.message.id === findActiveId);
      if (el && idx >= 0) {
        const offsets = listSizePrefix(sizes);
        el.scrollTop = Math.max(0, (offsets[idx] ?? 0) - el.clientHeight / 3);
      }
    }
    const prevOffsets = offsetsRef.current;
    const nextOffsets = listSizePrefix(sizes);
    if (
      el &&
      el.clientHeight > 0 &&
      prevOffsets.length > 1 &&
      !followLatest &&
      !isStuckToBottom(el)
    ) {
      const preserved = listPreserveScrollTop(prevOffsets, nextOffsets, el.scrollTop);
      if (Math.abs(preserved - el.scrollTop) > 0.5) el.scrollTop = preserved;
    }
    offsetsRef.current = nextOffsets;
    syncChatWindow(el);
    if (followLatest && !findActiveId) pinThreadToLatest(el);
    if (measurePainted(el)) setSizeTick((n) => n + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clusters, sizes, messages.length, session.id, findActiveId, followLatest]);

  useLayoutEffect(() => {
    if (!followLatest || findActiveId) return;
    pinThreadToLatest(threadRef.current);
  }, [followLatest, findActiveId, chatWin.start, chatWin.end, chatWin.height, threadRef]);

  useEffect(() => {
    const el = threadRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (followLatest && !findActiveId) pinThreadToLatest(el);
      if (measurePainted(el)) setSizeTick((n) => n + 1);
    });
    ro.observe(el);
    const tail = el.querySelector("[data-streaming=true]")?.closest(".thread-row");
    if (tail) ro.observe(tail);
    return () => ro.disconnect();
  }, [session.id, threadRef, followLatest, findActiveId, messages.length, turning, chatWin.end]);

  const painted = clusters.slice(chatWin.start, chatWin.end);
  const tailMessage = messages[messages.length - 1];
  /** The reply still receiving tokens: rendered block by block, never cached. */
  const lastReplyId = useMemo(() => {
    if (!lastUserId) return undefined;
    for (let i = messages.length - 1; i >= 0; i--) {
      const row = messages[i]!;
      if (row.id === lastUserId) return undefined;
      if (row.role === "assistant" && operatorVisibleText(row.role, row.content).trim()) {
        return row.id;
      }
    }
    return undefined;
  }, [messages, lastUserId]);
  /** The system note that ended the latest turn, when it is the newest row after your message. */
  const failedTurnId = useMemo(() => {
    const tail = messages[messages.length - 1];
    if (!lastUserId || tail?.role !== "system") return undefined;
    return messages.some((row) => row.id === lastUserId) ? tail.id : undefined;
  }, [messages, lastUserId]);
  const errorActions = useMemo<TurnErrorActions>(
    () => ({ onRetry: onRetryLast, onSwitchModel, onOpenSettings }),
    [onRetryLast, onSwitchModel, onOpenSettings],
  );
  /** When the running turn began: your latest message, else the reply being streamed. */
  const turnStartedAt = useMemo(() => {
    if (!turning) return undefined;
    const user = [...messages]
      .reverse()
      .find((row) => row.role === "user" && !row.steer && !row.hidden);
    if (user) return user.createdAt;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i]!.role === "assistant") return messages[i]!.createdAt;
    }
    return undefined;
  }, [turning, messages]);
  const streamingId = turning && tailMessage?.role === "assistant" ? tailMessage.id : undefined;
  /** Rows the map below renders as nothing (or only a divider): they do not break a speaker run. */
  function paintsNothing(block: ChatCluster): boolean {
    const m = block.message;
    if (hideLifecycleIds.has(m.id)) return true;
    const tools = block.kind === "turn" ? block.tools : [];
    return (
      m.role === "assistant" &&
      isBlankAssistant(m) &&
      !(thoughtTraces && thinkingTraceText(m)) &&
      !tools.length &&
      m.id !== workingOnBlank
    );
  }
  function previousPainted(index: number): ChatMessage | undefined {
    for (let i = index - 1; i >= 0; i--) {
      const block = clusters[i];
      if (block && !paintsNothing(block)) return block.message;
    }
    return undefined;
  }
  const turnMarks = useMemo(
    () =>
      chatTurnMarks(clusters, listSizePrefix(sizes), {
        skip: (id) => hideLifecycleIds.has(id),
        replyText: operatorVisibleText,
      }),
    [clusters, sizes, hideLifecycleIds],
  );

  return (
    <div className="thread-body">
      <div
        className="thread"
        ref={threadRef}
        role="log"
        aria-label="Chat messages"
        aria-live="off"
        tabIndex={0}
        onScroll={(event) => {
          const node = event.currentTarget;
          syncChatWindow(node, isStuckToBottom(node) || node.clientHeight <= 0);
          onScroll(event);
        }}
      >
        {messages.length === 0 && !viewing && (
          <p className="chat-empty-hint">
            {swarmMode
              ? "Say hi — ask what they should own, or give them a first task."
              : hostChat
                ? "This chat can read and edit files on this machine."
                : docker
                  ? "This chat runs in a container. Ask it to clone a repo or run commands."
                  : `This chat owns a ${guestLabel(session.os)} desktop.`}
          </p>
        )}
        <div className="list-window-spacer" style={{ height: chatWin.padTop }} />
        {painted.map((block, paintedIndex) => {
          const index = chatWin.start + paintedIndex;
          const m = block.message;
          const showNew = !viewing && m.id === newMarkerId;
          if (paintsNothing(block)) {
            return showNew ? (
              <div key={m.id} className="thread-row" data-thread-row={m.id}>
                <NewMessagesDivider />
              </div>
            ) : null;
          }
          const tools = stableTools(m.id, block.kind === "turn" ? block.tools : EMPTY_MESSAGES);
          const working = m.id === workingOnBlank;
          const prev = index > 0 ? clusters[index - 1]?.message : undefined;
          const continued = swarmMode
            ? Boolean(
                prev &&
                !m.compact &&
                !prev.compact &&
                (prev.role === "tool" ? "assistant" : prev.role) ===
                  (m.role === "tool" ? "assistant" : m.role) &&
                (prev.speaker?.displayName ?? "") === (m.speaker?.displayName ?? ""),
              )
            : continuesSpeakerRun(previousPainted(index), m);
          const who: ChatWho =
            m.role === "user"
              ? WHO_YOU
              : m.role === "system"
                ? WHO_LOCUS
                : swarmMode
                  ? swarmChatWho({
                      ...swarmWhoBase,
                      speaker: m.speaker,
                      preferRunning: working,
                    })
                  : WHO_AGENT;
          return (
            <ThreadRow
              key={m.id}
              message={m}
              tools={tools}
              sessionId={session.id}
              subagents={session.subagents}
              viewing={Boolean(viewing)}
              thoughtTraces={thoughtTraces}
              who={who}
              day={
                !prev ||
                new Date(prev.createdAt).toDateString() !== new Date(m.createdAt).toDateString()
                  ? new Date(m.createdAt).toLocaleDateString(undefined, {
                      month: "short",
                      day: "numeric",
                      year: "numeric",
                    })
                  : undefined
              }
              showNew={showNew}
              continued={continued}
              findHit={findHitSet.has(m.id)}
              findActive={findActiveId === m.id}
              pending={m.id === outboundId}
              working={working}
              workingLabel={working ? workingLabel : undefined}
              thinkingSnippet={working ? thinkingSnippet : undefined}
              turnStartedAt={working ? turnStartedAt : undefined}
              streaming={m.id === streamingId}
              liveWait={
                m.role === "system" &&
                isGuestStartNote(m.content) &&
                (waitingGuest || waitingStartNote)
              }
              canEditRetry={m.id === lastUserId && !turning && !viewing}
              canRegenerate={m.id === lastReplyId && !turning && !viewing}
              errorActions={
                m.id === failedTurnId && !turning && !viewing ? errorActions : undefined
              }
              cloneProgress={m.id === cloneStartId ? cloneProgress : undefined}
              imageProgress={m.id === buildStartId ? imageProgress : undefined}
              turnDiff={
                m.role === "assistant" && !working && !viewing ? turnDiffs.get(m.id) : undefined
              }
              turnOutcome={
                turnOutcome && m.id === turnOutcome.assistantId && !viewing && !turning
                  ? turnOutcome
                  : undefined
              }
              turnUsageText={turnUsageText}
              onOpenPath={onOpenPath}
              onOpenSubagent={onOpenSubagent}
              onEditLast={onEditLast}
              onRetryLast={onRetryLast}
              onCopyText={onCopyText}
              onContinue={onContinue}
              onUndoTurn={onUndoTurn}
              onMergeWorktree={onMergeWorktree}
            />
          );
        })}
        <div className="list-window-spacer" style={{ height: chatWin.padBottom }} />
        {session.lastCompact &&
        !messages.some((row) => row.compact && !isHiddenChatMessage(row)) ? (
          <div className="msg system compact">
            <div className="compact-notice" data-testid="compact-notice">
              {formatCompactNotice(session.lastCompact)}
            </div>
          </div>
        ) : null}
        {bootProgress && !showTailWorking ? (
          <div className="msg assistant">
            <BootStepsCard progress={bootProgress} onRetry={onRetryBoot} />
          </div>
        ) : null}
        {showTailWorking ? (
          <div className="msg assistant">
            <div className="who working-who">
              {workingWho.speaker ? (
                <PersonaAvatar
                  avatarId={workingWho.speaker.avatarId}
                  pose={workingWho.speaker.avatarPose}
                  accessory={workingWho.speaker.avatarAccessory}
                  accent={workingWho.speaker.avatarAccent}
                  size={18}
                />
              ) : null}
              {workingWho.name}
            </div>
            {bootProgress ? (
              <BootStepsCard progress={bootProgress} onRetry={onRetryBoot} />
            ) : (
              <WorkingIndicator
                label={workingLabel}
                thought={thoughtTraces ? thinkingSnippet : undefined}
                ticking
                resetKey={session.id}
                startedAt={turnStartedAt}
              />
            )}
            {viewing ? null : (
              <SubagentFold
                agents={session.subagents?.filter((row) => row.status === "running")}
                onOpen={onOpenSubagent}
              />
            )}
          </div>
        ) : null}
        {session.taskList?.length && !viewing && !mirrorsPlan(session) ? (
          <TaskListCard key={session.id} tasks={session.taskList} />
        ) : null}
        {session.subscriptions?.length && !viewing ? (
          <SubscriptionCard subscriptions={session.subscriptions} onRemove={onRemoveSubscription} />
        ) : null}
      </div>
      <ChatScrollIndicator
        threadRef={threadRef}
        revision={`${session.id}:${clusters.length}:${chatWin.height}:${sizeTick}`}
        marks={viewing ? undefined : turnMarks}
      />
    </div>
  );
});

function SearchExcerpt({
  message,
  tools,
  query,
}: {
  message: ChatMessage;
  tools: ChatMessage[];
  query: string;
}) {
  const q = query.toLowerCase();
  for (const { text, tool } of chatSearchParts(message, tools)) {
    const start = text.toLowerCase().indexOf(q);
    if (start < 0) continue;
    const end = start + query.length;
    return (
      <div className="chat-match">
        {tool ? "Tool output · " : ""}
        {start > 48 ? "…" : ""}
        <HighlightQuery text={text.slice(Math.max(0, start - 48), end + 64)} query={query} />
        {text.length > end + 64 ? "…" : ""}
      </div>
    );
  }
  return null;
}
