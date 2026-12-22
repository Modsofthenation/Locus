import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  exportSlackReviewTrace,
  slackReviewChatItems,
  SLACK_REVIEW_CHAT_PAGE,
  SLACK_REVIEW_CHAT_QUESTION_MAX,
  type SlackReviewActive,
  type SlackReviewChatItem,
  type SlackReviewConversation,
  type SlackReviewConversationList,
  type SlackReviewConversationSummary,
  type SlackReviewRun,
  type SlackReviewTrace,
} from "@locus/shared";
import { MarkdownBubble } from "@/components/chat/ChatThread";
import { ToolActivity } from "@/components/chat/ChatToolActivity";
import { ThinkingTrace } from "@/components/chat/ThinkingTrace";
import { InlineError } from "@/components/layout/Skeleton";
import { api } from "@/lib/api";
import { downloadTextFile } from "@/lib/chatExport";
import { Ago, MetaLine, OpenChatButton, OUTCOME_LABELS, PrLink } from "./SlackReviewRunRow";

/** How often the open chat is fetched while something in it is queued or running, and otherwise. */
const LIVE_POLL_MS = 2_000;
const IDLE_POLL_MS = 15_000;
/** Runs whose steps load with the chat; older ones load when asked for. */
const EAGER_RUNS = 3;
const NO_TOOLS: never[] = [];

/**
 * Reviewer text as Markdown, with images as links. The model read code a PR author wrote, so an
 * image it was talked into adding must not call out to a server just because the chat was opened.
 */
function ReviewText({ text }: { text: string }) {
  return <MarkdownBubble content={text.replace(/!(?=\[[^\]]*\]\()/g, "")} />;
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * Reviews → Chats: each PR's reviews and questions read as one agent chat, with a list on the left.
 * Mounted only while its tab is open, so it polls only then.
 */
export function SlackReviewChats(props: {
  selected: string | null;
  onSelect: (id: string | null) => void;
  reviewers: Array<{ id: string; name: string }>;
  onOpenChat?: (channelId: string, threadTs: string) => void;
}) {
  const { selected, onSelect } = props;
  const [list, setList] = useState<SlackReviewConversationList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [limit, setLimit] = useState(SLACK_REVIEW_CHAT_PAGE);
  const [query, setQuery] = useState("");
  const [reviewer, setReviewer] = useState("");
  const request = useRef(0);

  const load = useCallback(async () => {
    const mine = ++request.current;
    try {
      const next = await api.slackReviewConversations({ limit, q: query.trim(), reviewer });
      if (mine !== request.current) return;
      setList(next);
      setError(null);
    } catch (err) {
      if (mine === request.current) setError(message(err));
    }
  }, [limit, query, reviewer]);

  useEffect(() => {
    // Wait for a pause in typing before searching.
    const timer = window.setTimeout(() => void load(), query ? 200 : 0);
    return () => window.clearTimeout(timer);
  }, [load, query]);

  const live = list?.conversations.some((row) => row.live) ?? false;
  useEffect(() => {
    const timer = window.setInterval(() => void load(), live ? LIVE_POLL_MS * 2 : IDLE_POLL_MS);
    return () => window.clearInterval(timer);
  }, [live, load]);

  const reviewerName = (id: string) =>
    props.reviewers.find((row) => row.id === id)?.name || "Removed reviewer";
  const rows = list?.conversations ?? [];

  return (
    <div className="review-chats" data-open={selected ? "true" : undefined}>
      <div className="review-chats-list">
        <div className="review-chats-filter">
          <input
            type="search"
            value={query}
            placeholder="Find a PR"
            aria-label="Find a pull request"
            data-testid="review-chats-search"
            onChange={(event) => setQuery(event.target.value)}
          />
          {props.reviewers.length > 1 ? (
            <select
              value={reviewer}
              aria-label="Reviewer"
              onChange={(event) => setReviewer(event.target.value)}
            >
              <option value="">All reviewers</option>
              {props.reviewers.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.name || "PR reviewer"}
                </option>
              ))}
            </select>
          ) : null}
        </div>
        {error ? <InlineError message={error} onRetry={() => void load()} /> : null}
        {list && !rows.length ? (
          <p className="hint" data-testid="review-chats-empty">
            {query || reviewer
              ? "No reviews match."
              : "No reviews yet. Each pull request a reviewer looks at shows up here."}
          </p>
        ) : null}
        {!list && !error ? <p className="hint">Loading reviews…</p> : null}
        <ul data-testid="review-chats-list">
          {rows.map((row) => (
            <li key={row.id}>
              <ConversationButton
                row={row}
                reviewer={reviewerName(row.reviewerId)}
                current={row.id === selected}
                onSelect={onSelect}
              />
            </li>
          ))}
        </ul>
        {list && list.total > rows.length ? (
          <button
            type="button"
            className="btn small ghost"
            data-testid="review-chats-more"
            onClick={() => setLimit((n) => n + SLACK_REVIEW_CHAT_PAGE)}
          >
            Show more ({list.total - rows.length})
          </button>
        ) : null}
      </div>
      <div className="review-chats-main">
        {selected ? (
          <ReviewChat
            key={selected}
            id={selected}
            reviewerName={reviewerName}
            onBack={() => onSelect(null)}
            onOpenChat={props.onOpenChat}
            onChanged={load}
          />
        ) : (
          <p className="hint review-chats-pick">Pick a review to read it as a chat.</p>
        )}
      </div>
    </div>
  );
}

function ConversationButton(props: {
  row: SlackReviewConversationSummary;
  reviewer: string;
  current: boolean;
  onSelect: (id: string) => void;
}) {
  const { row } = props;
  const counts = [
    row.reviews > 1 ? `${row.reviews} reviews` : "",
    row.answers ? `${row.answers} question${row.answers === 1 ? "" : "s"}` : "",
  ];
  return (
    <button
      type="button"
      className="review-chats-row"
      aria-current={props.current ? "true" : undefined}
      data-testid="review-chats-row"
      onClick={() => props.onSelect(row.id)}
    >
      <span className="review-chats-row-head">
        <strong>{row.pr}</strong>
        <span className={`slack-reviewer-outcome ${row.live ?? row.outcome ?? ""}`}>
          {row.live
            ? row.live === "running"
              ? "Running"
              : "Queued"
            : row.outcome
              ? OUTCOME_LABELS[row.outcome]
              : ""}
        </span>
      </span>
      {row.preview ? <span className="review-chats-row-preview">{row.preview}</span> : null}
      <MetaLine
        parts={[
          props.reviewer,
          ...counts,
          row.dryRun ? "dry run" : "",
          <Ago key="at" iso={row.updatedAt} />,
        ]}
      />
    </button>
  );
}

function ReviewChat(props: {
  id: string;
  reviewerName: (id: string) => string;
  onBack: () => void;
  onOpenChat?: (channelId: string, threadTs: string) => void;
  onChanged: () => Promise<void>;
}) {
  const { id } = props;
  const [chat, setChat] = useState<SlackReviewConversation | null>(null);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);

  const load = useCallback(async () => {
    try {
      const next = await api.slackReviewConversation(id);
      if (!alive.current) return;
      setChat(next);
      setError(null);
    } catch (err) {
      if (alive.current) setError(message(err));
    }
  }, [id]);

  useEffect(() => {
    alive.current = true;
    void load();
    return () => {
      alive.current = false;
    };
  }, [load]);
  const live = Boolean(chat?.active.length);
  useEffect(() => {
    const timer = window.setInterval(() => void load(), live ? LIVE_POLL_MS : IDLE_POLL_MS);
    return () => window.clearInterval(timer);
  }, [live, load]);

  // Follow new steps while the reader is at the end, like the agent chat does.
  const threadRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const lastTop = useRef(0);
  const loaded = chat !== null;
  useLayoutEffect(() => {
    const content = contentRef.current;
    if (!loaded || !content) return;
    const pin = () => {
      const el = threadRef.current;
      if (el && following.current) el.scrollTop = el.scrollHeight;
    };
    pin();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(pin);
    observer.observe(content);
    return () => observer.disconnect();
  }, [loaded]);

  if (!chat) {
    return (
      <>
        <button type="button" className="btn small ghost review-chat-back" onClick={props.onBack}>
          Back
        </button>
        {error ? (
          <InlineError message={error} onRetry={() => void load()} />
        ) : (
          <p className="hint review-chats-pick">Loading chat…</p>
        )}
      </>
    );
  }
  return (
    <>
      <header className="review-chat-head">
        <button type="button" className="btn small ghost review-chat-back" onClick={props.onBack}>
          Back
        </button>
        <PrLink url={chat.url} pr={chat.pr} />
        <MetaLine parts={[props.reviewerName(chat.reviewerId)]} />
        <OpenChatButton
          channelId={chat.channelId}
          threadTs={chat.threadTs}
          onOpenChat={props.onOpenChat}
        />
      </header>
      {error ? <InlineError message={error} onRetry={() => void load()} /> : null}
      <div
        className="thread review-chat-thread"
        ref={threadRef}
        data-testid="review-chat-thread"
        onScroll={(event) => {
          const el = event.currentTarget;
          // Only scrolling up stops following: steps can also load between a pin and its event.
          if (el.scrollHeight - el.scrollTop - el.clientHeight < 40) following.current = true;
          else if (el.scrollTop < lastTop.current) following.current = false;
          lastTop.current = el.scrollTop;
        }}
      >
        <div ref={contentRef}>
          {chat.runs.map((run, i) => (
            <ReviewChatRun
              key={run.traceId ?? `${run.at}-${i}`}
              run={run}
              eager={i >= chat.runs.length - EAGER_RUNS}
            />
          ))}
          {chat.active.map((row) => (
            <ReviewChatRun key={row.traceId ?? row.since} active={row} eager />
          ))}
        </div>
      </div>
      <ReviewChatComposer
        chat={chat}
        onAsked={() => {
          following.current = true;
          void load();
          void props.onChanged();
        }}
      />
    </>
  );
}

/** One review or answer: its trace, fetched again while it runs, as chat messages. */
function ReviewChatRun(props: {
  run?: SlackReviewRun;
  active?: SlackReviewActive;
  /** Fetch the steps now rather than when asked. */
  eager: boolean;
}) {
  const { active } = props;
  // Polls return an equal run each time; keep the first so a finished chat never re-renders.
  const runJson = props.run ? JSON.stringify(props.run) : undefined;
  const run = useMemo(
    () => (runJson ? (JSON.parse(runJson) as SlackReviewRun) : undefined),
    [runJson],
  );
  const traceId = run?.traceId ?? active?.traceId;
  const running = active?.status === "running";
  const [wanted, setWanted] = useState(props.eager);
  const [trace, setTrace] = useState<SlackReviewTrace | undefined>();
  const [error, setError] = useState<string | null>(null);

  const finished = Boolean(run);
  const load = useCallback(async () => {
    if (!traceId) return;
    try {
      const next = await api.slackReviewerTrace(traceId);
      setTrace(next);
      setError(null);
    } catch (err) {
      setError(message(err));
    }
  }, [traceId]);
  useEffect(() => {
    // `finished` is a dependency so a run that just ended loads its last steps.
    if (wanted) void load();
  }, [wanted, load, finished]);
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => void load(), LIVE_POLL_MS);
    return () => window.clearInterval(timer);
  }, [running, load]);

  const id = traceId ?? run?.at ?? active?.since ?? "run";
  // `active` is a new object on each poll; the trace and status are what change the blocks.
  const items = useMemo(
    () => slackReviewChatItems({ id, run, active, trace }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [id, run, trace, active?.status],
  );
  const [request, ...rest] = items;
  const exportTrace = () => {
    if (!trace) return;
    const file = exportSlackReviewTrace(trace, "markdown");
    downloadTextFile(file.contents, file.filename, file.mime);
  };
  const steps = !traceId ? null : trace ? null : error ? (
    <p className="hint review-chat-aside">
      Steps for this run couldn&apos;t be loaded: {error}{" "}
      <button type="button" className="btn small ghost" onClick={() => void load()}>
        Try again
      </button>
    </p>
  ) : wanted ? (
    <p className="hint review-chat-aside">Loading steps…</p>
  ) : (
    <p className="review-chat-aside">
      <button
        type="button"
        className="btn small ghost"
        data-testid="review-chat-show-steps"
        onClick={() => setWanted(true)}
      >
        Show steps
      </button>
    </p>
  );
  return (
    <section
      className="review-chat-run"
      data-testid="review-chat-run"
      aria-label={request?.kind === "request" ? request.text : undefined}
    >
      {request ? (
        <ChatItem item={request} onExport={trace?.steps.length ? exportTrace : undefined} />
      ) : null}
      {steps}
      {rest.map((item, i) => (
        <ChatItem
          key={item.id}
          item={item}
          live={running}
          continued={item.kind === "agent" && rest[i - 1]?.kind === "agent"}
        />
      ))}
      {active ? (
        <p className="hint review-chat-aside" role="status">
          {running ? (active.kind === "answer" ? "Answering…" : "Reviewing…") : "Queued…"}
        </p>
      ) : null}
      {run ? <RunMeta run={run} /> : null}
    </section>
  );
}

function RunMeta({ run }: { run: SlackReviewRun }) {
  const approx = run.usage?.estimated ? "~" : "";
  return (
    <div className="review-chat-aside">
      <MetaLine
        parts={[
          run.model,
          run.usage
            ? `${approx}${run.usage.inputTokens.toLocaleString("en-US")} in / ${approx}${run.usage.outputTokens.toLocaleString("en-US")} out`
            : "",
          run.usd !== undefined ? `~$${run.usd.toFixed(run.usd < 0.01 ? 4 : 2)}` : "",
          <Ago key="at" iso={run.at} />,
        ]}
      />
    </div>
  );
}

function Fold(props: { label: string; text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="thinking-trace"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        <span className="thinking-trace-label">{props.label}</span>
      </summary>
      {open ? <pre className="thinking-trace-body">{props.text}</pre> : null}
    </details>
  );
}

const ChatItem = memo(function ChatItem(props: {
  item: SlackReviewChatItem;
  live?: boolean;
  /** The agent also wrote the block above: don't repeat its name. */
  continued?: boolean;
  onExport?: () => void;
}) {
  const { item } = props;
  switch (item.kind) {
    case "request":
      return (
        <div className="msg user" data-testid="review-chat-request">
          <div className="who">
            {item.who}
            <MetaLine parts={[<Ago key="at" iso={item.at} />]} />
            {props.onExport ? (
              <span className="msg-actions">
                <button type="button" className="btn small ghost" onClick={props.onExport}>
                  Export
                </button>
              </span>
            ) : null}
          </div>
          <div className="bubble review-chat-plain">{item.text}</div>
          {item.prompt ? (
            <Fold
              label={`Full prompt (${item.prompt.length.toLocaleString("en-US")} characters)`}
              text={item.prompt}
            />
          ) : null}
        </div>
      );
    case "agent":
      return (
        <div
          className={`msg assistant${props.continued ? " continued" : ""}`}
          data-testid="review-chat-agent"
        >
          {props.continued ? null : <div className="who">Reviewer</div>}
          {/* Reasoning opens while it is all there is, and folds once the agent moves on. */}
          <ThinkingTrace
            text={item.thinking}
            live={props.live && !item.text && !item.raw && !item.tools.length}
          />
          {item.text ? <ReviewText text={item.text} /> : null}
          {item.tools.length ? (
            <ToolActivity sessionId="" calls={item.tools} tools={NO_TOOLS} />
          ) : null}
          {item.raw ? <Fold label="Raw findings (JSON)" text={item.raw} /> : null}
        </div>
      );
    case "prompt":
      return (
        <div className="msg system review-chat-note">
          <Fold
            label={`Next prompt (${item.text.length.toLocaleString("en-US")} characters)`}
            text={item.text}
          />
        </div>
      );
    case "notes":
      return (
        <div className="msg system review-chat-note" data-testid="review-chat-notes">
          {item.notes.length > 3 ? (
            <Fold label={`${item.notes.length} review steps`} text={item.notes.join("\n")} />
          ) : (
            item.notes.map((note, i) => <p key={i}>{note}</p>)
          )}
        </div>
      );
    case "result":
      return (
        <div
          className="msg assistant review-chat-result"
          data-failed={item.failed ? "true" : undefined}
          data-testid="review-chat-result"
        >
          <div className="who">Result</div>
          <ReviewText text={item.text} />
        </div>
      );
  }
});

function ReviewChatComposer(props: { chat: SlackReviewConversation; onAsked: () => void }) {
  const { chat } = props;
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (chat.replyBlocked) {
    return (
      <p className="hint review-chat-blocked" data-testid="review-chat-blocked">
        {chat.replyBlocked}
      </p>
    );
  }
  const send = async () => {
    const question = text.trim();
    if (!question || sending) return;
    setSending(true);
    setError(null);
    try {
      await api.slackReviewAsk(chat.id, question);
      setText("");
      props.onAsked();
    } catch (err) {
      setError(message(err));
    } finally {
      setSending(false);
    }
  };
  return (
    <form
      className="review-chat-composer"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <textarea
        rows={2}
        value={text}
        maxLength={SLACK_REVIEW_CHAT_QUESTION_MAX}
        placeholder="Ask about this review"
        aria-label="Ask about this review"
        data-testid="review-chat-input"
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
          event.preventDefault();
          void send();
        }}
      />
      <div className="review-chat-composer-foot">
        <span className="hint">
          Your question and the answer are also posted in the Slack thread.
        </span>
        <button
          type="submit"
          className="btn small primary"
          disabled={!text.trim() || sending}
          data-testid="review-chat-send"
        >
          {sending ? "Sending…" : "Ask"}
        </button>
      </div>
      {error ? (
        <p className="review-chat-error" role="alert">
          {error}
        </p>
      ) : null}
    </form>
  );
}
