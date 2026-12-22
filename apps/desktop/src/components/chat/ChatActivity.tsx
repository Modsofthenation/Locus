import { checkCategory } from "@/lib/chatChecks";
import { activityStages, repeatedOperation, repeatedFailures } from "@/lib/chatReview";
import type { turnProgress } from "@/lib/chatTurn";
import { relativeDate } from "@/lib/chatTools";
import { askConfirm } from "@/lib/dialog";
import { formatTurnDuration } from "@/lib/turnOutcome";
import { useState, useEffect, useContext } from "react";
import {
  type AgentSession,
  type ChatMessage,
  toolCallCommand,
  toolActivitySummary,
  estimateTokens,
  formatUsageHint,
  resolveUsageRates,
  operatorVisibleText,
  toolCallState,
  toolActivityBadges,
} from "@locus/shared";
import { ConversationContext } from "./ConversationControls";
import { MermaidDiagram } from "../codebase/MermaidDiagram";
import { formatMarkdown } from "@/lib/markdown";
import { api } from "@/lib/api";

export function LiveProgress({
  insert,
  switchModel,
  session,
  connected,
  progress,
  working,
  status,
}: {
  insert?: (text: string) => void;
  switchModel?: () => void;
  session: AgentSession;
  connected: boolean;
  progress: ReturnType<typeof turnProgress>;
  working: string | null;
  status?: string;
}) {
  const [retryAt, setRetryAt] = useState(0);
  useEffect(() => {
    const seconds = status?.match(/Retrying in (\d+)s/)?.[1];
    setRetryAt(seconds ? Date.now() + Number(seconds) * 1000 : 0);
  }, [status, session.id]);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  const { turn, latest, calls, first, phase, liveThought } = progress;
  const failures = repeatedFailures(calls);
  const issue = failures.some(([, count]) => count >= 3)
    ? "Repeated command failures"
    : repeatedOperation(calls);
  const [ignored, dismiss] = useState("");
  const warning = issue && ignored !== calls.at(-1)?.id ? issue : undefined;
  const current = calls.filter((c) => toolCallState(c) === "running").at(-1);
  const currentCheck = current && checkCategory(toolCallCommand(current) ?? "");
  const start = Date.parse(turn[0]?.createdAt ?? session.updatedAt);
  const elapsed = Math.max(0, Math.floor((now - start) / 1000)) || 0;
  // Streaming deltas can arrive without changing the session timestamp.
  const [activityAt, setActivityAt] = useState(0);
  useEffect(() => {
    if (liveThought || latest?.content || latest?.thinking) setActivityAt(Date.now());
  }, [liveThought, latest?.content, latest?.thinking]);
  const lastActivity = calls.reduce(
    (time, c) => Math.max(time, Date.parse(c.finishedAt ?? c.lastActivityAt ?? c.startedAt) || 0),
    Math.max(activityAt, Date.parse(session.updatedAt) || start),
  );
  const quiet = Math.max(0, Math.floor((now - lastActivity) / 1000));
  const waiting = calls.some((c) => toolCallState(c) === "approval");
  const toolCount = calls.length + (calls.length === 1 ? " tool call" : " tool calls");
  const label = !connected
    ? "Reconnecting"
    : status
      ? status.replace(/Retrying in \d+s/, () =>
          retryAt
            ? "Retrying in " + Math.max(0, Math.ceil((retryAt - now) / 1000)) + "s"
            : "Retry pending",
        )
      : waiting
        ? "Approval required"
        : current
          ? (currentCheck ? currentCheck + " running" : current.name) +
            " · " +
            String(
              current.arguments?.path ??
                current.arguments?.command ??
                toolActivitySummary([current]),
            ).slice(0, 100)
          : calls.length
            ? phase + " · " + toolCount
            : phase;
  const tokens = turn.reduce(
    (n, m) =>
      n +
      (m.role === "assistant"
        ? (m.usage?.outputTokens ?? estimateTokens(m.content, session.context?.charsPerToken))
        : 0),
    0,
  );
  const plan = session.taskList ?? session.plan?.items ?? [];
  const done = plan.filter((t) => t.status === "done").length;
  return (
    <details className="chat-progress">
      <summary title={label}>
        <i className="desk-live" />
        <span className="chat-progress-label">
          {!waiting && connected && warning ? warning + " · " : null}
          {label}
        </span>
        {plan.length > 0 && (
          <span className="chat-progress-stat">
            {done}/{plan.length} tasks
          </span>
        )}
        {tokens > 0 && elapsed > 0 && (
          <span className="chat-progress-stat">~{(tokens / elapsed).toFixed(1)} tok/s</span>
        )}
        {quiet >= 60 && <span>No activity for {quiet}s</span>}
        <span>{elapsed}s</span>
      </summary>
      <div className="chat-progress-details">
        {turn[0]?.role === "user" && (
          <strong>{operatorVisibleText(turn[0].role, turn[0].content).slice(0, 160)}</strong>
        )}
        <div>{label}</div>
        {calls.length > 0 && (
          <div>
            {calls.filter((c) => c.finishedAt).length} finished ·{" "}
            {calls.filter((c) => toolCallState(c) === "running").length} running ·{" "}
            {calls.filter((c) => toolCallState(c) === "failed").length} errors
          </div>
        )}
        {quiet >= 60 && (
          <div>
            {!connected
              ? "Waiting for the connection to return."
              : waiting
                ? "Waiting for tool approval."
                : current
                  ? "Waiting for " + current.name + " to finish."
                  : "No new response from the agent yet."}
          </div>
        )}
        {connected && !waiting && (warning || quiet >= 90) && (
          <div className="chat-row">
            {insert && (
              <button
                type="button"
                className="btn small"
                onClick={() =>
                  insert(
                    "Pause and explain the blocker. Try a different approach before repeating the same operation.",
                  )
                }
              >
                Draft new approach
              </button>
            )}
            {switchModel && (
              <button type="button" className="btn small" onClick={switchModel}>
                Switch model
              </button>
            )}
            {warning && (
              <button
                type="button"
                className="btn small"
                onClick={() => dismiss(calls.at(-1)?.id ?? "")}
              >
                Keep working
              </button>
            )}
          </div>
        )}
        {failures.map(([command, count]) => (
          <div key={command} role="status">
            {command} failed {count} times. Steer the agent to inspect the failure before retrying.
          </div>
        ))}
        <div>
          {working && working + " · "}Steer now updates this turn. Alt+Enter queues it for after.
          Esc twice stops.
        </div>
        {plan.length > 0 && (
          <div>
            {done}/{plan.length} tasks <progress max={plan.length} value={done} />
          </div>
        )}
        {tokens > 0 && elapsed > 0 && (
          <div>~{(tokens / elapsed).toFixed(1)} output tokens/s over turn</div>
        )}
        <div>
          {toolActivityBadges(calls)
            .map((b) => b.count + " " + b.kind)
            .join(" · ")}
        </div>
        {first?.firstTokenAt && (
          <small>
            First token after{" "}
            {Math.max(0, (Date.parse(first.firstTokenAt) - start) / 1000).toFixed(1)}s
          </small>
        )}
        {plan.map((row) => (
          <div key={row.id}>
            {row.status === "done" ? "✓" : row.status === "in_progress" ? "◉" : "○"} {row.text}
          </div>
        ))}
        {calls.length > 0 && (
          <details>
            <summary>
              {activityStages(calls)
                .slice(-3)
                .map((s) => s.label + " (" + s.count + ")")
                .join(" → ")}{" "}
              · All operations
            </summary>
            {[...calls].reverse().map((c) => (
              <div key={c.id}>
                {toolCallState(c)} · {toolActivitySummary([c])} ·{" "}
                {formatTurnDuration(
                  (c.finishedAt ? Date.parse(c.finishedAt) : now) - Date.parse(c.startedAt),
                )}
              </div>
            ))}
          </details>
        )}
      </div>
    </details>
  );
}

export function MessageMeta({ row }: { row: ChatMessage }) {
  const ctx = useContext(ConversationContext);
  if (!ctx || !row.createdAt) return null;
  const date = new Date(row.createdAt);
  if (!Number.isFinite(+date)) return null;
  const assistant = row.role === "assistant";
  const times = (row.toolCalls ?? []).filter((c) => c.finishedAt);
  const duration = times.length
    ? formatTurnDuration(
        Math.max(...times.map((c) => Date.parse(c.finishedAt!))) -
          Math.min(...times.map((c) => Date.parse(c.startedAt))),
      )
    : undefined;
  const usage = row.usage
    ? formatUsageHint(
        row.usage,
        row.replyModel && row.replyProviderId === ctx.provider?.id
          ? resolveUsageRates(ctx.provider, row.replyModel)
          : undefined,
      )
    : "";
  return (
    <span className="chat-stamp" title={date.toLocaleString()}>
      {assistant && (
        <span className="chat-avatar" aria-hidden>
          {(row.speaker?.displayName || row.replyModel || "Agent").slice(0, 1).toUpperCase()}
        </span>
      )}
      {assistant && row.replyModel ? row.replyModel + " · " : ""}
      {relativeDate(row.createdAt)}
      {duration ? " · tools " + duration : ""}
      {usage ? " · " + usage : ""}
    </span>
  );
}

export function RichPreview({ language, source }: { language: string; source: string }) {
  if (language === "mermaid") return <MermaidDiagram source={source} />;
  const html = language === "html" ? source : formatMarkdown(source);
  return (
    <iframe
      className="chat-preview"
      sandbox=""
      referrerPolicy="no-referrer"
      title={language + " preview"}
      srcDoc={
        "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'\"><style>body{background:white;color:#222;font:15px system-ui}pre{white-space:pre-wrap}</style>" +
        html
      }
    />
  );
}
/** Languages whose snippets render as something other than their source in Artefacts. */
const PREVIEWABLE_SNIPPETS = new Set(["html", "svg", "mermaid", "markdown", "md"]);
/** Shorter non-previewable snippets are readable inline; no "Open snippet" button for them. */
const MIN_SNIPPET_LINES = 4;

export function snippetLabel(language: string, index: number, total: number): string {
  const lang = language ? language.toUpperCase() : "code";
  return `Open ${lang} snippet${total > 1 ? ` ${index + 1}` : ""}`;
}

export function ResponseTools({ content, messageId }: { content: string; messageId: string }) {
  const ctx = useContext(ConversationContext);
  if (!ctx) return null;
  const blocks = [...content.matchAll(/^```([\w.+-]*)[^\n]*\n([\s\S]*?)^```[ \t]*$/gm)];
  const paths = [
    ...new Set([...content.matchAll(/`([\w./-]+\.[a-zA-Z0-9]+(?::\d+)?)`/g)].map((m) => m[1]!)),
  ];
  const snippets = blocks
    .map(([, language = "", source = ""], index) => ({ language, source, index }))
    .filter(
      ({ language, source }) =>
        language !== "locus-form" &&
        (PREVIEWABLE_SNIPPETS.has(language.toLowerCase()) ||
          source.split("\n").filter((line) => line.trim()).length >= MIN_SNIPPET_LINES),
    );
  const forms = blocks
    .map(([, language, source = ""], index) => ({ language, source, index }))
    .filter(({ language }) => language === "locus-form");
  return (
    <>
      {paths.length > 0 || snippets.length > 0 ? (
        <div
          className="chat-row chat-response-refs"
          role="group"
          aria-label="Files and snippets in this reply"
        >
          {paths.map((path) => (
            <button
              key={path}
              className="btn small chat-response-file"
              draggable
              onDragStart={(e) => e.dataTransfer.setData("application/x-locus-context", "@" + path)}
              title={`Open ${path} in the editor`}
              aria-label={`Open file ${path}`}
              onClick={() => {
                const [file, line] = path.split(":");
                ctx.openPath(file!, Number(line) || undefined);
              }}
            >
              {path}
            </button>
          ))}
          {snippets.map(({ language, index }, n) => (
            <button
              key={index}
              className="btn small chat-response-snippet"
              title="Open this code snippet in the Artefacts panel"
              onClick={() => ctx.preview?.(messageId + "-" + index)}
            >
              {snippetLabel(language, n, snippets.length)}
            </button>
          ))}
        </div>
      ) : null}
      {forms.map(({ source, index }) => (
        <div key={index} className="desk-row">
          <ResponseForm source={source} insert={ctx.insert} />
        </div>
      ))}
    </>
  );
}
export function FileActions({ path, sessionId }: { path: string; sessionId: string }) {
  const ctx = useContext(ConversationContext);
  const [diff, setDiff] = useState<string>();
  const [error, setError] = useState("");
  if (!ctx) return null;
  return (
    <>
      <button
        className="btn small ghost"
        onClick={async () => {
          if (diff !== undefined) {
            setDiff(undefined);
            return;
          }
          try {
            setError("");
            setDiff(
              (await api.workspaceGitHunks(sessionId, path)).items.map((h) => h.patch).join("\n"),
            );
          } catch {
            setError("Git diff unavailable for this workspace.");
          }
        }}
      >
        Diff
      </button>
      {error && <small>{error}</small>}
      {diff !== undefined && (
        <div className="chat-diff">
          <pre>{diff || "No tracked changes"}</pre>
          <div className="chat-row">
            {diff && (
              <>
                <button
                  className="btn small"
                  onClick={() => ctx.insert("Explain this change.\n" + diff)}
                >
                  Explain
                </button>
                <button className="btn small" onClick={() => ctx.insert(diff)}>
                  Attach diff
                </button>
              </>
            )}
            {diff && (
              <button
                className="btn small danger"
                onClick={async () => {
                  if (
                    !(await askConfirm({
                      title: "Discard changes to " + path + "?",
                      body: "This restores the entire file to HEAD, including staged changes and edits outside this turn. This cannot be undone from chat.",
                      danger: true,
                      confirmLabel: "Discard file changes",
                    }))
                  )
                    return;
                  try {
                    const fresh = (await api.workspaceGitHunks(sessionId, path)).items;
                    if (
                      !fresh.length ||
                      fresh.some((h) => h.path !== path) ||
                      fresh.map((h) => h.patch).join("\n") !== diff
                    ) {
                      setError("The file changed. Refresh the diff first.");
                      return;
                    }
                    await api.workspaceGitDiscard(sessionId, [path]);
                    setDiff("");
                    setError("");
                  } catch {
                    setError("Could not restore this file.");
                  }
                }}
              >
                Revert file
              </button>
            )}
          </div>
        </div>
      )}
    </>
  );
}

export function ResponseForm({ source, insert }: { source: string; insert: (s: string) => void }) {
  const [edits, setEdits] = useState<Record<number, string>>({});
  const [answer, setAnswer] = useState(""),
    [note, setNote] = useState("");
  let form: { question?: string; options?: string[]; steps?: string[] };
  try {
    form = JSON.parse(source);
  } catch {
    return null;
  }
  const choices = form?.options ?? form?.steps;
  if (
    typeof form?.question !== "string" ||
    !Array.isArray(choices) ||
    !choices.every((x) => typeof x === "string")
  )
    return null;
  return (
    <fieldset className="desk-form">
      <legend>{form.question}</legend>
      {choices.slice(0, 24).map((x, i) => (
        <label key={i}>
          <input
            type={form.steps ? "checkbox" : "radio"}
            checked={answer.split(",").includes(String(i))}
            onChange={(e) =>
              setAnswer(
                form.steps
                  ? [
                      ...answer.split(",").filter((v) => v && v !== String(i)),
                      ...(e.target.checked ? [String(i)] : []),
                    ].join(",")
                  : String(i),
              )
            }
          />
          {form.steps ? (
            <input
              aria-label={"Step " + (i + 1)}
              value={edits[i] ?? x}
              onChange={(e) => setEdits({ ...edits, [i]: e.target.value })}
            />
          ) : (
            x
          )}
        </label>
      ))}
      <textarea
        aria-label="Additional instructions"
        placeholder="Additional instructions"
        value={note}
        onChange={(e) => setNote(e.target.value)}
      />
      <button
        className="btn"
        disabled={!answer && !note}
        onClick={() =>
          insert(
            [
              form.question,
              ...answer
                .split(",")
                .filter(Boolean)
                .map((i) => edits[Number(i)] ?? choices[Number(i)]),
              note,
            ]
              .filter(Boolean)
              .join("\n"),
          )
        }
      >
        Add to draft
      </button>
    </fieldset>
  );
}
