import { useContext } from "react";
import { ActivityContext, ConversationContext } from "./ConversationControls";
import { parentChatCalls, isChatSubagent, chatSubagent } from "@/lib/chatSubagents";
import type { ReactNode } from "react";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  isTaskListToolName,
  isHiddenCursorPlanTool,
  patchFilesFromTool,
  slackPostDraftText,
  toolActivityGroups,
  toolKind,
  type PatchFile,
  toolActivityOpen,
  toolActivityStatus,
  toolActivitySummary,
  toolChipBits,
  toolChipLabel,
  toolChipStatus,
  toolChipMeta,
  toolCallState,
  toolActivityState,
  toolActivityBadges,
  tokenizeJson,
  stripExitTrailer,
  type ToolChipMeta,
  toolBrand,
  isAskUserToolName,
  isBlenderScriptCall,
  isRequestIntegrationToolName,
  askUserQuestion,
  askUserChoices,
  askUserAllowsFreeText,
  askUserItems,
  askUserIntro,
  formatAskUserReply,
  isPublishTool,
  testGateAnswer,
  testGateSkipRequest,
  formatTestGateDuration,
  TEST_GATE_CHOICES,
  TEST_GATE_CHOICE_LABELS,
  TEST_GATE_PROMPT_TOOL,
  type ChatMessage,
  type SubagentLive,
  type TestGateChoice,
  type ToolCall,
} from "@locus/shared";
import { api } from "@/lib/api";
import { prUrlFromToolOutput } from "@/lib/markdown";
import { screenshotSrc } from "./GuestTimeline";
import { useDialogFocus } from "@/lib/useDialogFocus";
import { showNotice } from "@/lib/notice";
import { askPrompt } from "@/lib/dialog";
import { IconClose } from "@/components/layout/Icons";
import { BusyButton, InlineError } from "@/components/layout/Skeleton";
import { EditRun, ToolPatch } from "./PatchCard";
import { SubagentCard } from "./SubagentCard";
import { IntegrationSetupCard } from "./IntegrationSetupCard";
import { ToolBrandIcon } from "./ToolBrandIcon";
import { ToolKindBadge, ToolKindIcon, ToolStateMark } from "./ToolKindIcon";
import { ToolTiming } from "./ToolTiming";

// Keep tool order in the transcript. Only adjacent, successful single-file
// edits share a preview. Multi-file patches keep their own review controls.
const editCache = new WeakMap<ToolCall, PatchFile | null>();
function completedEdit(call: ToolCall) {
  if (
    !call.finishedAt ||
    call.approval === "denied" ||
    call.images?.length ||
    toolCallState(call) !== "done"
  )
    return null;
  const kind = toolKind(call.name);
  if (kind !== "edit" && kind !== "write") return null;
  if (!editCache.has(call)) {
    const files = patchFilesFromTool(call.name, call.arguments);
    editCache.set(call, files.length === 1 ? files[0]! : null);
  }
  return editCache.get(call);
}

function activityRows(calls: ToolCall[]) {
  const groups: ToolCall[][] = [];
  const previews = new Map<ToolCall, Map<string, PatchFile[]>>();
  const grouped = new Set<ToolCall>();
  let run: ToolCall[] = [];
  let files = new Map<string, PatchFile[]>();
  for (const group of toolActivityGroups(calls)) {
    const call = group[0]!;
    const file = group.length === 1 && completedEdit(call);
    if (!file) {
      groups.push(group);
      run = [];
      continue;
    }
    if (!run.length) {
      files = new Map();
      groups.push(run);
    }
    run.push(call);
    if (!files.has(file.path)) files.set(file.path, []);
    files.get(file.path)!.push(file);
    if (run.length > 1) {
      previews.set(run[0]!, files);
      grouped.add(call);
    }
  }
  return { groups, previews, grouped };
}

export const ToolActivity = memo(function ToolActivity({
  sessionId,
  replyId = "",
  active = false,
  calls,
  tools,
  subagents,
  onOpenPath,
  onOpenSubagent,
}: {
  sessionId: string;
  replyId?: string;
  active?: boolean;
  calls: ToolCall[];
  tools: ChatMessage[];
  subagents?: SubagentLive[];
  onOpenPath?: (path: string, line?: number) => void;
  onOpenSubagent?: (agent: SubagentLive) => void;
}) {
  const mode = useContext(ActivityContext);
  const byId = new Map(tools.filter((row) => row.toolCallId).map((row) => [row.toolCallId!, row]));
  const shown = onOpenSubagent ? parentChatCalls(calls) : calls;
  const completed =
    mode === "Clean" &&
    shown.every((call) => toolCallState(call) === "done" && !isChatSubagent(call));
  const { groups: rows, previews, grouped } = activityRows(shown);
  const groups = completed && shown.length ? [shown] : rows;
  return (
    <>
      {groups.map((group) => {
        const visible = group.filter(
          (call) => !isTaskListToolName(call.name) && !isHiddenCursorPlanTool(call.name),
        );
        if (!visible.length) return null;
        const spawnCalls = onOpenSubagent ? visible.filter((call) => isChatSubagent(call)) : [];
        const rest = onOpenSubagent ? visible.filter((call) => !isChatSubagent(call)) : visible;
        const edits = !completed && previews.get(group[0]!);
        const status = toolActivityStatus(rest.length ? rest : visible);
        const needsOpen =
          mode === "Detailed" ||
          rest.some((call) => toolCallState(call) === "failed") ||
          toolActivityOpen(rest.length ? rest : visible);
        const groupState = toolActivityState(rest.length ? rest : visible);
        const badges = toolActivityBadges(rest);
        return (
          // Key on the first call: a call joining the group must not remount (and collapse) it.
          <div key={group[0]!.id} className="tool-activity-group">
            {spawnCalls.map((call) => {
              const tool =
                byId.get(call.id) ??
                tools.find((row) => row.toolCalls?.some((item) => item.id === call.id));
              const result = call.result ?? tool?.content;
              const agent = chatSubagent(call, replyId, active, subagents, result, calls);
              return <SubagentCard key={call.id} agent={agent} onOpen={onOpenSubagent!} />;
            })}
            {rest.length ? (
              <details
                className="tool-activity"
                data-testid="tool-activity"
                data-state={groupState}
                {...(needsOpen ? { open: true } : {})}
              >
                <summary>
                  <ToolStateMark state={groupState} />
                  {badges.length ? (
                    <span className="tool-activity-badges">
                      {badges.length === 1 && (edits || badges[0]!.count === 1) ? (
                        <ToolKindIcon kind={badges[0]!.kind} />
                      ) : (
                        badges.map((badge) => (
                          <ToolKindBadge key={badge.kind} kind={badge.kind} count={badge.count} />
                        ))
                      )}
                    </span>
                  ) : null}
                  <span className="tool-activity-label">
                    {edits
                      ? `${rest.length} edits across ${edits.size} ${edits.size === 1 ? "file" : "files"}`
                      : toolActivitySummary(rest)}
                  </span>
                  {status ? <span className="tool-activity-status">{status}</span> : null}
                </summary>
                <div className="tool-activity-body">
                  {rest.map((call) => (
                    <ToolChip
                      key={call.id}
                      sessionId={sessionId}
                      call={call}
                      result={toolCallResult(call, byId, tools)}
                      onOpenPath={onOpenPath}
                    />
                  ))}
                </div>
              </details>
            ) : null}
            {rest.map((call) => {
              if (grouped.has(call)) return null;
              const files = previews.get(call);
              if (files)
                return (
                  <EditRun
                    key={call.id}
                    files={files}
                    sessionId={sessionId}
                    onOpenPath={onOpenPath}
                  />
                );
              return (
                <ToolFollowup
                  key={`${call.id}-followup`}
                  sessionId={sessionId}
                  call={call}
                  result={toolCallResult(call, byId, tools)}
                  onOpenPath={onOpenPath}
                />
              );
            })}
          </div>
        );
      })}
      {tools.map((tool) => (
        <ToolExtras key={`extras-${tool.id}`} sessionId={sessionId} message={tool} />
      ))}
    </>
  );
});

/** Show this much of a tool's output until the reader asks for all of it. */
export const TOOL_OUTPUT_PREVIEW_CHARS = 20_000;

function ToolOutput({ text }: { text: string }) {
  const [all, setAll] = useState(false);
  if (all || text.length <= TOOL_OUTPUT_PREVIEW_CHARS) return <pre>{text}</pre>;
  const hidden = text.length - TOOL_OUTPUT_PREVIEW_CHARS;
  return (
    <>
      <pre>{text.slice(0, TOOL_OUTPUT_PREVIEW_CHARS)}</pre>
      <button type="button" className="btn small ghost" onClick={() => setAll(true)}>
        Show all ({hidden.toLocaleString()} more characters)
      </button>
    </>
  );
}

/** JSON with keys, strings, numbers and literals coloured. */
function JsonPre({ value }: { value: unknown }) {
  const text = JSON.stringify(value, null, 2) ?? "";
  const tokens = useMemo(() => tokenizeJson(text), [text]);
  return (
    <pre className="tool-json">
      {tokens.map((token, index) =>
        token.kind === "space" || token.kind === "punct" ? (
          token.text
        ) : (
          <span key={index} className={`json-${token.kind}`}>
            {token.text}
          </span>
        ),
      )}
    </pre>
  );
}

/** Shell output framed as a terminal: the command, its exit code, then its output. */
function TerminalOutput({ meta, text }: { meta: ToolChipMeta; text: string }) {
  const controls = useContext(ConversationContext);
  return (
    <div className="tool-terminal" data-testid="tool-terminal">
      {meta.commands?.length ? (
        <div className="tool-terminal-head">
          <code className="tool-terminal-cmd">
            {meta.commands.map((cmd, index) => (
              <span key={index} className="tool-terminal-line">
                <span className="tool-terminal-prompt" aria-hidden="true">
                  ${" "}
                </span>
                {cmd}
              </span>
            ))}
          </code>
          {meta.exitCode != null ? <ExitBadge code={meta.exitCode} /> : null}
        </div>
      ) : null}
      {controls && (
        <div className="chat-row">
          <button
            className="btn small"
            onClick={() =>
              void navigator.clipboard
                .writeText(text)
                .catch(() => showNotice("Clipboard unavailable"))
            }
          >
            Copy output
          </button>
          <button
            className="btn small"
            onClick={() =>
              controls.insert(
                "Explain this terminal output.\n" + (meta.commands ?? []).join("\n") + "\n" + text,
              )
            }
          >
            Explain output
          </button>
        </div>
      )}
      {text ? <ToolOutput text={meta.exitCode != null ? stripExitTrailer(text) : text} /> : null}
    </div>
  );
}

function ExitBadge({ code }: { code: number }) {
  return (
    <span className={`tool-badge ${code === 0 ? "ok" : "bad"}`} data-testid="tool-exit">
      exit {code}
    </span>
  );
}

/** Per-kind facts beside the label: exit code, +/− lines, match count, host. */
function ChipBadges({ meta, hideExit }: { meta: ToolChipMeta; hideExit?: boolean }) {
  const parts: ReactNode[] = [];
  if (meta.exitCode != null && !hideExit) parts.push(<ExitBadge key="exit" code={meta.exitCode} />);
  if (meta.added != null || meta.removed != null) {
    parts.push(
      <span key="diff" className="tool-badge diff" data-testid="tool-diffstat">
        {meta.added ? <span className="diff-add">+{meta.added}</span> : null}
        {meta.removed ? <span className="diff-del">−{meta.removed}</span> : null}
        {!meta.added && !meta.removed ? "no changes" : null}
      </span>,
    );
  }
  if (meta.matches != null) {
    parts.push(
      <span
        key="matches"
        className={`tool-badge${meta.matches ? "" : " empty"}`}
        data-testid="tool-matches"
      >
        {meta.matches === 1 ? "1 match" : `${meta.matches.toLocaleString()} matches`}
      </span>,
    );
  }
  if (meta.host) {
    parts.push(
      <span key="host" className="tool-badge host">
        {meta.host}
      </span>,
    );
  }
  return parts.length ? <span className="tool-badges">{parts}</span> : null;
}

/** The site's own icon for a web call, falling back to the globe if it will not load. */
function WebIcon({ host }: { host?: string }) {
  const [broken, setBroken] = useState(false);
  if (!host || broken) return <ToolKindIcon kind="web" />;
  return (
    <img
      className="tool-favicon"
      src={`https://${host}/favicon.ico`}
      alt=""
      width={12}
      height={12}
      referrerPolicy="no-referrer"
      loading="lazy"
      onError={() => setBroken(true)}
    />
  );
}

/** One call in a tool activity group. Its body (args, output) only mounts while open. */
function ToolChip({
  sessionId,
  call,
  result,
  onOpenPath,
}: {
  sessionId: string;
  call: ToolCall;
  result?: string;
  onOpenPath?: (path: string, line?: number) => void;
}) {
  const error = call.error;
  const chipOpen = call.approval === "needed" && !call.finishedAt;
  const askPending = isAskUserToolName(call.name) && chipOpen;
  const mode = useContext(ActivityContext);
  const expanded =
    mode === "Detailed" || chipOpen || toolCallState({ ...call, result, error }) === "failed";
  const [open, setOpen] = useState(expanded);
  useEffect(() => {
    setOpen(expanded);
  }, [expanded]);
  const brand = toolBrand(call.name, call.arguments, result);
  const meta = useMemo(
    () => toolChipMeta(call.name, call.arguments, result, error),
    [call.name, call.arguments, result, error],
  );
  const state = toolCallState({ ...call, result, error });
  // The exit code moves to a badge; the rest of the label stays as text.
  const bits = toolChipBits(call.name, call.arguments, result, error).filter(
    (bit) => !(meta.exitCode != null && bit === `exit ${meta.exitCode}`),
  );
  const pathBit = meta.path && onOpenPath && bits.length > 1 ? 1 : -1;
  return (
    <div className="tool-call" data-state={state} data-kind={meta.kind}>
      <details
        className={`tool-chip${askPending ? " ask-user-chip" : ""}`}
        data-state={state}
        open={open}
        onToggle={(event) => setOpen(event.currentTarget.open)}
      >
        <summary>
          <ToolStateMark state={state} />
          {brand ? (
            <ToolBrandIcon brand={brand} />
          ) : meta.kind === "web" ? (
            <WebIcon host={meta.host} />
          ) : (
            <ToolKindIcon kind={meta.kind} />
          )}
          <span className="tool-chip-label">
            {bits.map((bit, index) => (
              <span key={index}>
                {index ? " · " : null}
                {index === pathBit ? (
                  <button
                    type="button"
                    className="tool-chip-path"
                    title={`Open ${meta.path}`}
                    onClick={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      onOpenPath!(meta.path!, meta.line);
                    }}
                  >
                    {bit}
                  </button>
                ) : (
                  bit
                )}
              </span>
            ))}
          </span>
          <ChipBadges meta={meta} />
          <span className="tool-sr">
            {" · "}
            {state === "failed" ? "failed" : toolChipStatus({ ...call, result, error })}
          </span>
          <ToolTiming call={call} />
        </summary>
        {open ? (
          <>
            {askPending ? (
              <AskUserPrompt sessionId={sessionId} call={call} />
            ) : chipOpen ? (
              <details className="tool-args">
                <summary>Details</summary>
                <JsonPre value={toolArgsPreview(call.name, call.arguments, result)} />
              </details>
            ) : null}
            {result &&
            !(chipOpen && isBlenderScriptCall(call.name, call.arguments)) &&
            !patchFilesFromTool(call.name, call.arguments, result).length ? (
              meta.kind === "terminal" ? (
                <TerminalOutput meta={meta} text={result} />
              ) : (
                <ToolOutput text={result} />
              )
            ) : error ? (
              meta.kind === "terminal" ? (
                <TerminalOutput meta={meta} text={error} />
              ) : (
                <ToolOutput text={error} />
              )
            ) : !call.finishedAt && call.approval !== "needed" ? (
              meta.kind === "terminal" && meta.commands?.length ? (
                <TerminalOutput meta={meta} text="" />
              ) : (
                <JsonPre value={toolArgsPreview(call.name, call.arguments, result)} />
              )
            ) : null}
          </>
        ) : null}
      </details>
    </div>
  );
}

function toolCallResult(
  call: ToolCall,
  byId: Map<string, ChatMessage>,
  tools: ChatMessage[],
): string | undefined {
  const tool =
    byId.get(call.id) ?? tools.find((row) => row.toolCalls?.some((item) => item.id === call.id));
  return call.result ?? tool?.content;
}

const ToolFollowup = memo(function ToolFollowup({
  sessionId,
  call,
  result,
  onOpenPath,
}: {
  sessionId: string;
  call: ToolCall;
  result?: string;
  onOpenPath?: (path: string, line?: number) => void;
}) {
  const pr = call.name === "git_pr" ? prUrlFromToolOutput(result ?? "") : undefined;
  const hasPatch = useMemo(
    () => Boolean(patchFilesFromTool(call.name, call.arguments, result).length),
    [call.name, call.arguments, result],
  );
  const needsApproval =
    call.approval === "needed" && !call.finishedAt && !isAskUserToolName(call.name);
  const images = call.images ?? [];
  if (!hasPatch && !pr && !needsApproval && !images.length) return null;
  return (
    <div className="tool-followup" data-testid="tool-followup">
      {images.length ? <ToolImages sessionId={sessionId} call={call} /> : null}
      {hasPatch ? (
        <ToolPatch
          name={call.name}
          args={call.arguments}
          result={result}
          sessionId={sessionId}
          callId={call.id}
          onOpenPath={onOpenPath}
        />
      ) : null}
      {pr ? (
        <p className="bubble">
          <a href={pr} target="_blank" rel="noreferrer">
            {pr}
          </a>
        </p>
      ) : null}
      {needsApproval ? (
        call.name === "slack_post" ? (
          <SlackPostDraft sessionId={sessionId} call={call} />
        ) : call.name === "brain_brief" ? (
          <BrainBriefDraft sessionId={sessionId} call={call} />
        ) : call.name === TEST_GATE_PROMPT_TOOL ? (
          <TestGatePrompt sessionId={sessionId} call={call} />
        ) : isRequestIntegrationToolName(call.name) ? (
          <IntegrationSetupCard sessionId={sessionId} call={call} />
        ) : isBlenderScriptCall(call.name, call.arguments) ? (
          <BlenderScriptApproval sessionId={sessionId} call={call} script={result} />
        ) : (
          <ApprovalRow sessionId={sessionId} call={call} />
        )
      ) : null}
    </div>
  );
});

/** The operator approves the exact text shown here: the server runs this copy, not the file. */
function BlenderScriptApproval({
  sessionId,
  call,
  script,
}: {
  sessionId: string;
  call: ToolCall;
  script?: string;
}) {
  return (
    <div className="blender-script-approval">
      <p className="approval-note">
        Run <code>{String(call.arguments.script ?? "script.py")}</code> on{" "}
        <code>{String(call.arguments.file ?? "the scene")}</code>? This Python runs on your computer
        with your permissions, and the scene is saved afterwards.
      </p>
      {script ? (
        <pre className="blender-script" tabIndex={0} aria-label="Blender script">
          <code>{script}</code>
        </pre>
      ) : (
        <p className="approval-note">The script could not be shown, so it cannot be approved.</p>
      )}
      <ApprovalRow sessionId={sessionId} call={call} once blocked={!script} />
    </div>
  );
}

function ApprovalRow({
  sessionId,
  call,
  once = false,
  blocked = false,
}: {
  sessionId: string;
  call: ToolCall;
  /** Asks every time, so there is nothing to "always allow". */
  once?: boolean;
  /** Only Deny is offered. */
  blocked?: boolean;
}) {
  const callId = call.id;
  const [working, setWorking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const publish = isPublishTool(call.name);
  const skip = publish ? testGateSkipRequest(call.arguments) : { requested: false };

  async function resolve(
    decision: "approved" | "denied",
    opts: { always?: boolean; answer?: string; busy?: string } = {},
  ) {
    if (working) return;
    setWorking(opts.busy ?? decision);
    setError(null);
    try {
      await api.resolveApproval(sessionId, callId, decision, opts.answer, opts.always);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update approval");
      setWorking(null);
    }
  }

  async function denyWithNote() {
    if (working) return;
    const note = await askPrompt({
      title: "Deny with a note",
      body: "Tell the agent why, or what to do instead.",
      confirmLabel: "Deny",
    });
    if (note == null) return;
    await resolve("denied", { answer: note.trim() || undefined, busy: "denied-note" });
  }

  return (
    <div
      className="approval-card"
      data-testid="approval-card"
      role="group"
      aria-label={`Approve ${call.name}?`}
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.altKey || event.ctrlKey || event.metaKey || working) return;
        const target = event.target as HTMLElement | null;
        if (target?.closest("input, textarea, select")) return;
        const key = event.key.toLowerCase();
        if (key === "a") {
          event.preventDefault();
          if (!blocked) void resolve("approved");
        } else if (key === "d") {
          event.preventDefault();
          void resolve("denied");
        } else if (key === "n") {
          event.preventDefault();
          void denyWithNote();
        }
      }}
    >
      {skip.requested ? (
        <p className="approval-note" data-testid="approval-skip-request">
          The agent asks to skip the test gate
          {skip.reason ? <>: &ldquo;{skip.reason}&rdquo;</> : "."}
        </p>
      ) : null}
      <div className="approval-row">
        <BusyButton
          className="btn small primary"
          disabled={Boolean(working) || blocked}
          busy={working === "approved"}
          busyLabel="Approving…"
          title={publish ? "Approve and run the workspace tests first (A)" : "Approve (A)"}
          aria-keyshortcuts="A"
          onClick={() => void resolve("approved")}
        >
          {publish ? "Approve, run tests" : "Approve"}
        </BusyButton>
        {publish ? (
          <>
            <BusyButton
              className="btn small"
              disabled={Boolean(working)}
              busy={working === "skip"}
              busyLabel="Approving…"
              title="Publish without running the workspace tests"
              onClick={() =>
                void resolve("approved", { answer: testGateAnswer("skip"), busy: "skip" })
              }
            >
              Approve, skip tests
            </BusyButton>
            <BusyButton
              className="btn small"
              disabled={Boolean(working)}
              busy={working === "defer"}
              busyLabel="Approving…"
              title="Publish now, then run the tests in the background and post the result here"
              onClick={() =>
                void resolve("approved", { answer: testGateAnswer("defer"), busy: "defer" })
              }
            >
              Approve, test after
            </BusyButton>
          </>
        ) : null}
        {once ? null : (
          <BusyButton
            className="btn small"
            disabled={Boolean(working)}
            title="Allow this tool for the rest of this session"
            aria-label="Allow this tool for the rest of this session"
            onClick={() => void resolve("approved", { always: true })}
          >
            Always allow
          </BusyButton>
        )}
        <BusyButton
          className="btn small"
          disabled={Boolean(working)}
          busy={working === "denied"}
          busyLabel="Denying…"
          title="Deny (D)"
          aria-keyshortcuts="D"
          onClick={() => void resolve("denied")}
        >
          Deny
        </BusyButton>
        <BusyButton
          className="btn small ghost"
          disabled={Boolean(working)}
          busy={working === "denied-note"}
          busyLabel="Denying…"
          title="Deny and tell the agent why (N)"
          aria-keyshortcuts="N"
          onClick={() => void denyWithNote()}
        >
          Deny with note…
        </BusyButton>
        {error ? <InlineError message={error} /> : null}
      </div>
      <p className="approval-keys" aria-hidden="true">
        With this card focused: <kbd>A</kbd> approve · <kbd>D</kbd> deny · <kbd>N</kbd> deny with
        note
      </p>
    </div>
  );
}

function useCountdown(deadline: string | undefined): number | undefined {
  const target = deadline ? Date.parse(deadline) : NaN;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!Number.isFinite(target)) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [target]);
  return Number.isFinite(target) ? Math.max(0, Math.ceil((target - now) / 1000)) : undefined;
}

function formatCountdown(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return m ? `${m}:${String(s).padStart(2, "0")}` : `${s}s`;
}

/** Countdown card before a slow git_push / git_pr test gate; no answer runs the tests. */
function TestGatePrompt({ sessionId, call }: { sessionId: string; call: ToolCall }) {
  const [working, setWorking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const args = call.arguments ?? {};
  const tool = args.tool === "git_pr" ? "the pull request" : "the push";
  const last = formatTestGateDuration(
    typeof args.lastDurationMs === "number" ? args.lastDurationMs : undefined,
  );
  const reason = typeof args.reason === "string" ? args.reason : undefined;
  const command = typeof args.command === "string" ? args.command : undefined;
  const left = useCountdown(typeof args.deadline === "string" ? args.deadline : undefined);

  async function choose(choice: TestGateChoice | "deny") {
    if (working) return;
    setWorking(choice);
    setError(null);
    try {
      await (choice === "deny"
        ? api.resolveApproval(sessionId, call.id, "denied")
        : api.resolveApproval(sessionId, call.id, "approved", testGateAnswer(choice)));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send your choice");
      setWorking(null);
    }
  }

  return (
    <div className="test-gate-prompt" data-testid="test-gate-prompt">
      <p className="approval-note">
        {args.skipRequested ? (
          <>
            The agent asks to skip the tests before {tool}
            {reason ? <>: &ldquo;{reason}&rdquo;</> : null}.
          </>
        ) : (
          <>The tests before {tool} are slow.</>
        )}{" "}
        {last ? <>The last run took {last}. </> : null}
        {command ? (
          <>
            Command: <code>{command}</code>.{" "}
          </>
        ) : null}
        {left !== undefined ? (
          <strong>
            {left > 0
              ? `The tests run automatically in ${formatCountdown(left)} if you don't choose.`
              : "Running the tests…"}
          </strong>
        ) : null}
      </p>
      <div className="approval-row">
        {TEST_GATE_CHOICES.map((choice) => (
          <BusyButton
            key={choice}
            className={choice === "run" ? "btn small primary" : "btn small"}
            disabled={Boolean(working)}
            busy={working === choice}
            busyLabel="Sending…"
            onClick={() => void choose(choice)}
          >
            {TEST_GATE_CHOICE_LABELS[choice]}
          </BusyButton>
        ))}
        <BusyButton
          className="btn small"
          disabled={Boolean(working)}
          busy={working === "deny"}
          busyLabel="Cancelling…"
          title={`Don't publish: cancel ${tool}`}
          onClick={() => void choose("deny")}
        >
          Don&apos;t publish
        </BusyButton>
        {error ? <InlineError message={error} /> : null}
      </div>
    </div>
  );
}

function ToolExtras({ sessionId, message }: { sessionId: string; message: ChatMessage }) {
  const shot = screenshotSrc(sessionId, message);
  return (
    <>
      {shot ? <ShotCard sessionId={sessionId} message={message} /> : null}
      {message.artifactName ? (
        <a
          className="bubble-artifact"
          href={`/api/sessions/${sessionId}/artifacts/${encodeURIComponent(message.artifactName)}${message.artifactKind ? `?kind=${message.artifactKind}` : ""}`}
          target="_blank"
          rel="noreferrer"
        >
          {message.artifactName}
        </a>
      ) : null}
      {message.recordingName ? (
        <video
          className="bubble-recording"
          controls
          playsInline
          src={`/api/sessions/${sessionId}/recordings/${encodeURIComponent(message.recordingName)}`}
        >
          Guest recording
        </video>
      ) : null}
    </>
  );
}

function toolArgsPreview(
  name: string,
  args: Record<string, unknown>,
  result?: string,
): Record<string, unknown> {
  if (typeof args.patch !== "string" || !patchFilesFromTool(name, args, result).length) return args;
  return { ...args, patch: `… ${args.patch.split("\n").length} lines` };
}

export function ShotCard({ sessionId, message }: { sessionId: string; message: ChatMessage }) {
  const src = screenshotSrc(sessionId, message);
  const [open, setOpen] = useState(false);
  if (!src) return null;
  const call = message.toolCalls?.[0];
  const title = call?.name ?? "Guest screenshot";
  const status = call
    ? toolChipStatus({
        approval: call.approval,
        finishedAt: call.finishedAt,
        error: call.error,
        result: call.result ?? message.content,
      })
    : "captured";
  const raw =
    message.role === "tool" &&
    message.content.trim() &&
    !patchFilesFromTool(call?.name ?? "", call?.arguments, message.content).length
      ? message.content
      : undefined;
  return (
    <>
      <details className="shot-card" data-testid="shot-card">
        <summary>
          <span className="shot-card-thumb">
            <img alt="" src={src} />
          </span>
          <span className="shot-card-copy">
            <strong>{title}</strong>
            <span>{status}</span>
          </span>
        </summary>
        <button
          type="button"
          className="shot-card-open"
          onClick={() => setOpen(true)}
          title="Open screenshot"
        >
          <img className="shot-card-full" alt="Guest screenshot" src={src} />
        </button>
        {raw ? <pre>{raw}</pre> : null}
      </details>
      {open ? (
        <MediaLightbox src={src} alt="Guest screenshot" onClose={() => setOpen(false)} />
      ) : null}
    </>
  );
}

/** Images a tool returned (e.g. a CLI agent reading a PNG), shown under its chip. */
function ToolImages({ sessionId, call }: { sessionId: string; call: ToolCall }) {
  const [open, setOpen] = useState<string>();
  const label = toolChipLabel(call.name, call.arguments, call.result, call.error);
  return (
    <div className="tool-images" data-testid="tool-images">
      {(call.images ?? []).map((img) => {
        const src = `/api/sessions/${sessionId}/screenshots/${encodeURIComponent(img.name)}`;
        return (
          <button
            key={img.name}
            type="button"
            className="tool-image"
            onClick={() => setOpen(src)}
            title={`Open ${label}`}
          >
            <img alt={label} src={src} loading="lazy" />
          </button>
        );
      })}
      {open ? <MediaLightbox src={open} alt={label} onClose={() => setOpen(undefined)} /> : null}
    </div>
  );
}

function MediaLightbox(props: { src: string; alt: string; onClose: () => void }) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogFocus(true, props.onClose, dialogRef);
  return (
    <div
      className="media-lightbox"
      data-testid="media-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={props.alt}
      ref={dialogRef}
      onClick={props.onClose}
    >
      <button
        type="button"
        className="media-lightbox-close"
        aria-label="Close"
        onClick={(event) => {
          event.stopPropagation();
          props.onClose();
        }}
      >
        <IconClose />
      </button>
      <img
        className="media-lightbox-img"
        src={props.src}
        alt={props.alt}
        onClick={(event) => event.stopPropagation()}
      />
    </div>
  );
}

function SlackPostDraft({ sessionId, call }: { sessionId: string; call: ToolCall }) {
  const initial = slackPostDraftText(call.arguments);
  const [text, setText] = useState(initial);
  const [working, setWorking] = useState(false);

  useEffect(() => {
    setText(slackPostDraftText(call.arguments));
  }, [call.id, call.arguments]);

  async function resolve(decision: "approved" | "denied") {
    if (working) return;
    setWorking(true);
    try {
      await api.resolveApproval(
        sessionId,
        call.id,
        decision,
        decision === "approved" ? text : undefined,
      );
    } catch (err) {
      showNotice(err instanceof Error ? err.message : "Could not resolve draft");
    } finally {
      setWorking(false);
    }
  }

  return (
    <div className="slack-draft" data-testid="slack-draft">
      <div className="slack-draft-head">Draft Slack message</div>
      <p className="hint">Edit, then Send. Locus will not post until you do.</p>
      <textarea
        value={text}
        rows={4}
        data-testid="slack-draft-text"
        onChange={(e) => setText(e.target.value)}
      />
      <div className="row-actions">
        <button
          className="btn small"
          type="button"
          disabled={working}
          onClick={() => void resolve("denied")}
        >
          Deny
        </button>
        <button
          className="btn small primary"
          type="button"
          disabled={working || !text.trim()}
          data-testid="slack-draft-send"
          onClick={() => void resolve("approved")}
        >
          Send
        </button>
      </div>
    </div>
  );
}

function brainBriefDraftText(args: Record<string, unknown> | undefined): string {
  return typeof args?.body === "string" ? args.body : "";
}

function BrainBriefDraft({ sessionId, call }: { sessionId: string; call: ToolCall }) {
  const initial = brainBriefDraftText(call.arguments);
  const [text, setText] = useState(initial);
  const [working, setWorking] = useState(false);
  const issue = typeof call.arguments.issue === "string" ? call.arguments.issue : "issue";

  useEffect(() => {
    setText(brainBriefDraftText(call.arguments));
  }, [call.id, call.arguments]);

  async function resolve(decision: "approved" | "denied") {
    if (working) return;
    setWorking(true);
    try {
      await api.resolveApproval(
        sessionId,
        call.id,
        decision,
        decision === "approved" ? text : undefined,
      );
    } catch (err) {
      showNotice(err instanceof Error ? err.message : "Could not resolve briefing");
    } finally {
      setWorking(false);
    }
  }

  return (
    <div className="slack-draft" data-testid="brain-brief-draft">
      <div className="slack-draft-head">Brain briefing for {issue}</div>
      <p className="hint">Edit, then Approve. Locus will not post until you do.</p>
      <textarea
        value={text}
        rows={8}
        data-testid="brain-brief-text"
        aria-label="Brain briefing"
        onChange={(e) => setText(e.target.value)}
      />
      <div className="row-actions">
        <button
          className="btn small"
          type="button"
          disabled={working}
          onClick={() => void resolve("denied")}
        >
          Deny
        </button>
        <button
          className="btn small primary"
          type="button"
          disabled={working || !text.trim()}
          data-testid="brain-brief-approve"
          onClick={() => void resolve("approved")}
        >
          Approve
        </button>
      </div>
    </div>
  );
}

function AskUserPrompt({ sessionId, call }: { sessionId: string; call: ToolCall }) {
  const items = askUserItems(call.arguments);
  const intro = askUserIntro(call.arguments);
  const series = items.length > 1;
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [typed, setTyped] = useState<Record<string, string>>({});

  function answerFor(id: string): string {
    const typedVal = (typed[id] ?? "").trim();
    if (typedVal) return typedVal;
    return (picked[id] ?? "").trim();
  }

  function skip() {
    void api.resolveApproval(sessionId, call.id, "denied");
  }

  if (!series) {
    const question = items[0]?.question || askUserQuestion(call.arguments);
    const choices = items[0]?.choices ?? askUserChoices(call.arguments);
    const allowFree = items[0]?.allowFreeText ?? askUserAllowsFreeText(call.arguments);
    return (
      <div className="ask-user" data-testid="ask-user">
        {question ? <p className="ask-user-q">{question}</p> : null}
        {choices.length ? (
          <div className="ask-user-choices">
            {choices.map((choice) => (
              <button
                key={choice}
                type="button"
                className="ask-user-choice"
                onClick={() => void api.resolveApproval(sessionId, call.id, "approved", choice)}
              >
                {choice}
              </button>
            ))}
          </div>
        ) : null}
        {allowFree ? (
          <form
            className="ask-user-bar"
            onSubmit={(event) => {
              event.preventDefault();
              const answer = text.trim();
              if (!answer) return;
              void api.resolveApproval(sessionId, call.id, "approved", answer);
            }}
          >
            <input
              value={text}
              onChange={(event) => setText(event.target.value)}
              placeholder="Type an answer"
              aria-label="Type an answer"
            />
            <button type="submit" className="btn small primary" disabled={!text.trim()}>
              Send
            </button>
          </form>
        ) : null}
        <div className="ask-user-actions">
          <button type="button" className="btn small ghost" onClick={skip}>
            Skip
          </button>
        </div>
      </div>
    );
  }

  const allAnswered = items.every((item) => answerFor(item.id).length > 0);

  return (
    <div className="ask-user" data-testid="ask-user">
      {intro ? <p className="ask-user-intro">{intro}</p> : null}
      {items.map((item, index) => (
        <div key={item.id} className="ask-user-item">
          <p className="ask-user-q">
            <span className="ask-user-n">{index + 1}</span>
            {item.question}
          </p>
          {item.choices.length ? (
            <div className="ask-user-choices">
              {item.choices.map((choice) => (
                <button
                  key={choice}
                  type="button"
                  className={`ask-user-choice${picked[item.id] === choice ? " picked" : ""}`}
                  aria-pressed={picked[item.id] === choice}
                  onClick={() => setPicked((cur) => ({ ...cur, [item.id]: choice }))}
                >
                  {choice}
                </button>
              ))}
            </div>
          ) : null}
          {item.allowFreeText ? (
            <input
              className="ask-user-input"
              value={typed[item.id] ?? ""}
              onChange={(event) => setTyped((cur) => ({ ...cur, [item.id]: event.target.value }))}
              placeholder={item.choices.length ? "Or type an answer" : "Type an answer"}
              aria-label={item.question}
            />
          ) : null}
        </div>
      ))}
      <div className="ask-user-actions">
        <button
          type="button"
          className="btn small primary"
          disabled={!allAnswered}
          onClick={() => {
            const answers: Record<string, string> = {};
            for (const item of items) answers[item.id] = answerFor(item.id);
            void api.resolveApproval(
              sessionId,
              call.id,
              "approved",
              formatAskUserReply(items, answers),
            );
          }}
        >
          Continue
        </button>
        <button type="button" className="btn small ghost" onClick={skip}>
          Skip
        </button>
      </div>
    </div>
  );
}
