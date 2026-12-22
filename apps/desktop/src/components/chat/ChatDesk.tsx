import { dragContext } from "./ContextDrops";
import { ChapterList } from "./ChatReview";
import { Inbox } from "./Inbox";
import { TeamPlan } from "./TeamPlan";
import { Knowledge } from "./Knowledge";
import { Trust } from "./Trust";
import { ChangeReview } from "./ChangeReview";
import { plainText } from "@/lib/chatTools";
import { askPrompt } from "@/lib/dialog";
import { IconChat, IconGear, IconReview, IconTaskBurst, IconClock } from "../layout/Icons";
import { IconSearch, IconCompress, IconRepo, IconPanelRight } from "../layout/Icons";
import { Tooltip } from "../layout/Tooltip";
import "./chat-ux.css";
import { createPortal } from "react-dom";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type AgentSession, sessionRuntime } from "@locus/shared";
import { sessionShowsBrowser } from "@/lib/mobileShell";
import { BrowserPane } from "../guest/BrowserPane";
import { useStore } from "@/state/store";
import { api } from "@/lib/api";
import { artifacts, download, segments, transcript } from "@/lib/chatDesk";
import { dialogue } from "@/lib/conversation";
import { pref, savePref } from "@/lib/chatWorkspace";
import type { TurnOutcome } from "@/lib/turnOutcome";
import { AgentBoard } from "./AgentBoard";
import { ArtifactView } from "./ArtifactView";
import { FileActions } from "./ChatActivity";
import type { ConversationPanel } from "./ConversationControls";

/** Topbar width (after workspace actions) needed to dock the chat toolbar beside the title. */
export const DESK_DOCK_MIN = 420;
/** Below this docked width the branch name collapses to its icon. */
export const DESK_NARROW_BELOW = 640;

export const defaults = {
  focus: false,
  width: 780,
  size: 15,
  enter: true,
  rail: true,
  sound: false,
  advanced: true,
  panelWidth: 385,
  grace: 0,
  restoreFiles: false,
  restoreText: true,
  followTheme: false,
  sticky: false,
  shortcut: "k",
  tint: "Theme",
};
export type Options = typeof defaults;
export type DeskPage =
  | "Inbox"
  | "Review"
  | "Memory"
  | "Plan"
  | "Trust"
  | "Outline"
  | "Context"
  | "Files"
  | "Artefacts"
  | "Agents"
  | "Settings"
  | "Commands";

const destinations: { label: string; icon: typeof IconChat; views: DeskPage[] }[] = [
  { label: "Chat", icon: IconChat, views: ["Inbox", "Outline"] },
  { label: "Changes", icon: IconReview, views: ["Review", "Files", "Artefacts"] },
  { label: "Context", icon: IconClock, views: ["Context", "Memory", "Trust"] },
  { label: "Agents", icon: IconTaskBurst, views: ["Agents", "Plan"] },
  { label: "Settings", icon: IconGear, views: ["Settings", "Commands"] },
];
const inspectorHelp: Record<DeskPage, string> = {
  Inbox:
    "Find a conversation or start one in this workspace. Select chats to move or archive them together.",
  Outline: "Jump to a prompt or event in this chat. Use Bookmarks to revisit saved messages.",
  Context:
    "Check what goes into your prompts, set instructions for this chat or reuse selected messages.",
  Trust: "Compare the agent’s report with its permissions, tool calls and recorded checks.",
  Files:
    "Open a file to inspect it, use Diff to see changes or choose Mention to add its path to your draft.",
  Review:
    "Review tracked changes one hunk at a time. Tick a hunk to mark it reviewed. Choose Accept & stage to include it in the next commit.",
  Artefacts:
    "Preview code and images from replies. Use History to revisit earlier versions of a snippet.",
  Agents:
    "Add chats to compare answers, work in separate conversations or follow events on a shared timeline.",
  Plan: "Create tasks, assign agents and set dependencies. Review each assignment before approving it.",
  Memory:
    "Save decisions and preferences on this device. Add a note to a draft to share it with a model.",
  Settings: "Adjust how chats look and how you send messages. Export this conversation below.",
  Commands: "Search for an action. Press Enter to run the first match or choose one from the list.",
};

function FileLabel({ path }: { path: string }) {
  const split = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1;
  return (
    <>
      <strong>{path.slice(split)}</strong>
      {split > 0 && (
        <small>
          {path
            .slice(0, split)
            .split(/(?<=[/\\])/)
            .map((part, i) => (
              <span key={i}>
                {part}
                <wbr />
              </span>
            ))}
        </small>
      )}
    </>
  );
}

export function ChatDesk({
  chatSlot,
  session,
  peers,
  marks,
  options,
  change,
  page,
  show,
  artifact,
  choose,
  insert,
  open,
  jump,
  actions,
  outcome,
  extra,
  files,
  usage,
  progress,
  panel,
}: {
  chatSlot?: HTMLDivElement | null;
  session: AgentSession;
  peers: AgentSession[];
  marks: string[];
  options: Options;
  change: (o: Partial<Options>) => void;
  page: DeskPage | null;
  show: (page: DeskPage | null) => void;
  artifact: string;
  choose: (id: string) => void;
  insert: (s: string) => void;
  open: (p: string) => void;
  jump: (id: string) => void;
  actions: Record<string, () => void>;
  outcome?: TurnOutcome;
  extra: string;
  files: File[];
  usage: string;
  progress: number;
  panel: (p: ConversationPanel) => void;
}) {
  const { state, dispatch } = useStore();
  const searchBox = useRef<HTMLInputElement>(null);
  const [filter, setFilter] = useState(""),
    [wide, setWide] = useState(false),
    [instructions, setInstructions] = useState(session.instructions ?? ""),
    [note, setNote] = useState("");
  const [renaming, rename] = useState(false);
  const titleTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(titleTimer.current), []);
  const [picked, setPicked] = useState<string[]>([]);
  const [modified, setModified] = useState<Record<string, string>>({});
  const [git, setGit] = useState<{ branch: string; files: { path: string }[] } | null>();
  const [stale, setStale] = useState<string[]>([]);
  const [eventType, filterEvents] = useState("");
  const events = useMemo(() => segments(session.messages, marks), [session.messages, marks]);
  const items = useMemo(
    () => (page === "Artefacts" ? artifacts(session.messages) : []),
    [page, session.messages],
  );
  const item = items.find((a) => a.id === artifact) ?? items.at(-1);
  const header = useRef<HTMLDivElement>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const inspector = useRef<HTMLElement>(null);
  const isOpen = !!page;
  const group = destinations.find((g) => page && g.views.includes(page));
  useEffect(() => {
    if (!isOpen) return;
    const active = document.activeElement;
    inspector.current
      ?.querySelector<HTMLButtonElement>('.desk-tabs [aria-pressed="true"]')
      ?.focus();
    return () => {
      if (
        document.activeElement === document.body &&
        active instanceof HTMLElement &&
        active.isConnected
      ) {
        active.focus({ preventScroll: true });
      }
    };
  }, [isOpen]);
  const [slotWidth, setSlotWidth] = useState(0);
  const compact = !!chatSlot && !options.focus;
  // The compact toolbar is ~5 icons plus a truncated branch, so it docks into the topbar
  // (one header row) down to narrow windows; below DESK_DOCK_MIN it gets its own row.
  const docked = compact && slotWidth >= DESK_DOCK_MIN;
  // Narrow: the branch shows as an icon only (full name in its tooltip).
  const narrow = docked && slotWidth < DESK_NARROW_BELOW;
  // Measure the space left after workspace actions, even with the preview pane open.
  useLayoutEffect(() => {
    const main = chatSlot?.parentElement;
    if (!main || typeof ResizeObserver === "undefined") return;
    const measure = () => setSlotWidth(main.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(main);
    return () => observer.disconnect();
  }, [chatSlot]);
  const [projectText, setProjectText] = useState<string>();
  const [projectOriginal, setProjectOriginal] = useState("");
  const projectId = session.projectId;
  const projectPath = "chat-instructions.md";
  async function projectFile(id: string) {
    const entries = await api.projectContext(id);
    return entries.some((e) => e.path === projectPath)
      ? (await api.projectContextRead(id, projectPath)).content
      : "";
  }
  const [index, setIndex] = useState(-1);
  const commands = Object.entries(actions).filter(([label]) =>
    label.toLowerCase().includes(filter.toLowerCase()),
  );
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (e.isComposing || document.querySelector('[role="dialog"]')) return;
      const inChat =
        header.current?.closest(".chat")?.contains(e.target as Node) ||
        toolbar.current?.contains(e.target as Node);
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === options.shortcut && inChat) {
        e.preventDefault();
        e.stopPropagation();
        show(page === "Commands" ? null : "Commands");
      }
      if (
        e.key === "Escape" &&
        page &&
        inChat &&
        !(e.target instanceof Element && e.target.closest('[role="menu"]')) &&
        inspector.current?.contains(e.target as Node)
      ) {
        e.stopPropagation();
        show(null);
      }
      if (
        inChat &&
        e.altKey &&
        e.shiftKey &&
        ["ArrowDown", "ArrowUp"].includes(e.key) &&
        events.length
      ) {
        e.preventDefault();
        const next =
          index < 0
            ? e.key === "ArrowDown"
              ? 0
              : events.length - 1
            : (index + (e.key === "ArrowDown" ? 1 : -1) + events.length) % events.length;
        setIndex(next);
        jump(events[next]!.id);
      }
    }
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [page, events, index, jump, show, options.shortcut]);
  useEffect(() => {
    if (page && page !== "Commands") savePref("lastPanel", page);
    if (page === "Commands") searchBox.current?.focus();
    setFilter("");
    setProjectText(undefined);
    setNote("");
    if (!page) setWide(false);
  }, [page]);
  useEffect(() => {
    if (page !== "Files" && page !== "Context" && session.messages.length) return;
    let live = true;
    void api
      .workspaceGit?.(session.id)
      .then((g) => {
        if (live) setGit(g);
      })
      .catch(() => {
        if (live) setGit(null);
      });
    return () => {
      live = false;
    };
  }, [session.id, page, session.messages.length]);
  async function check() {
    const baseline = pref<Record<string, string>>("mtime." + session.id, {});
    const paths = Array.from(
      new Set(Array.from(extra.matchAll(/Pinned file @([^\n]+)/g), (m) => m[1]!)),
    ).slice(0, 20);
    const times: Record<string, string> = {};
    const changed: string[] = [];
    await Promise.all(
      paths.map(async (path) => {
        try {
          const file = await api.workspaceFile(session.id, path);
          times[path] = file.mtime;
          if (baseline[path] && baseline[path] !== file.mtime) changed.push(path);
        } catch {
          changed.push(path);
        }
      }),
    );
    setModified(times);
    setStale(changed);
    savePref("mtime." + session.id, times);
    setNote("Checked " + paths.length + " pinned paths against the previous check.");
  }
  const branch = session.worktree?.branch || git?.branch;
  const changedPaths =
    page === "Files"
      ? Array.from(new Set([...(outcome?.files ?? []), ...(git?.files ?? [])].map((f) => f.path)))
      : [];
  const other = state.sessions.filter(
    (s) => s.id !== session.id && !s.archived && s.messages.length,
  );
  function mention(path: string) {
    insert("@" + path);
    if (wide || (header.current?.clientWidth ?? 0) < 850) show(null);
  }
  const rows = page === "Context" ? dialogue(session.messages) : [];
  const related = state.sessions.filter(
    (s) =>
      s.id === (session.branchedFrom?.sessionId ?? session.id) ||
      (s.branchedFrom?.sessionId === (session.branchedFrom?.sessionId ?? session.id) &&
        !!s.branchedFrom &&
        !s.archived),
  );
  const current = related.indexOf(session);
  const tools = (
    <div
      className="desk-head"
      data-compact={compact || undefined}
      data-narrow={narrow || undefined}
      ref={toolbar}
      role="group"
      aria-label="Chat tools"
    >
      <Tooltip label="Conversations">
        <button
          aria-label="Conversation inbox"
          aria-pressed={page === "Inbox"}
          onClick={() => show(page === "Inbox" ? null : "Inbox")}
        >
          <IconChat />
        </button>
      </Tooltip>
      {compact ? (
        <button
          className="desk-title"
          onClick={actions.Navigate}
          aria-label={branch ? "Browse conversations · branch " + branch : "Browse conversations"}
          title={branch ? "Browse conversations · " + branch : "Browse conversations"}
        >
          {session.chatLibrary?.temporary && <span className="desk-temporary">Temporary</span>}
          {branch && <IconRepo />}
          <span className="desk-branch">{branch || "Browse chats"}</span>
          <span aria-hidden>▾</span>
        </button>
      ) : (
        <button
          className="desk-title"
          disabled={renaming}
          onClick={(e) => {
            if (e.detail === 0) {
              actions.Navigate?.();
              return;
            }
            window.clearTimeout(titleTimer.current);
            titleTimer.current = window.setTimeout(() => actions.Navigate?.(), 320);
          }}
          onDoubleClick={async () => {
            window.clearTimeout(titleTimer.current);
            rename(true);
            try {
              const title = await askPrompt({ title: "Rename conversation", value: session.title });
              if (title?.trim())
                dispatch({
                  type: "session",
                  session: await api.patchSession(session.id, { title: title.trim() }),
                });
            } catch (e) {
              setNote(String(e));
              show("Inbox");
            } finally {
              rename(false);
            }
          }}
          title="Navigate conversations · double-click to rename"
        >
          <strong>{session.title} ▾</strong>
          <small>
            {session.chatLibrary?.temporary ? "Temporary · " : ""}
            {sessionRuntime(session)}
            {branch ? " · " + branch : ""} · {session.model}
          </small>
        </button>
      )}
      {related.length > 1 && (
        <>
          <button
            aria-label="Previous branch"
            onClick={() =>
              dispatch({
                type: "select",
                id: related[(current + related.length - 1) % related.length]!.id,
              })
            }
          >
            ‹
          </button>
          <small>
            {current + 1}/{related.length}
          </small>
          <button
            aria-label="Next branch"
            onClick={() =>
              dispatch({ type: "select", id: related[(current + 1) % related.length]!.id })
            }
          >
            ›
          </button>
        </>
      )}
      <span className="desk-head-sep" aria-hidden />
      <Tooltip label="Find in chat">
        <button aria-label="Open chat search" onClick={actions.Find}>
          <IconSearch />
        </button>
      </Tooltip>
      {/* Entering focus mode lives in Commands; only the way back out stays on the bar. */}
      {options.focus ? (
        <Tooltip label="Exit focus mode">
          <button aria-label="Toggle focus mode" onClick={() => change({ focus: false })}>
            <IconCompress />
          </button>
        </Tooltip>
      ) : null}
      <Tooltip label={page ? "Hide inspector" : "Show inspector"}>
        <button
          aria-label="Inspector"
          aria-expanded={!!page}
          onClick={() => show(page ? null : pref<DeskPage>("lastPanel", "Outline"))}
        >
          <IconPanelRight />
        </button>
      </Tooltip>
      <Tooltip
        label={
          "Command palette · focus mode, export and more (Ctrl+" +
          options.shortcut.toUpperCase() +
          ")"
        }
      >
        <button
          aria-label="Commands"
          aria-keyshortcuts={"Control+" + options.shortcut.toUpperCase()}
          onClick={() => show(page === "Commands" ? null : "Commands")}
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
          >
            <path d="M9 9H6a3 3 0 1 1 3-3v12a3 3 0 1 1-3-3h12a3 3 0 1 1-3 3V6a3 3 0 1 1 3 3H9Z" />
          </svg>
        </button>
      </Tooltip>
    </div>
  );
  return (
    <>
      <div className="desk-host" ref={header} data-docked={docked || undefined}>
        {docked && chatSlot ? createPortal(tools, chatSlot) : tools}
      </div>
      {!session.messages.length && (
        <section className="desk-start">
          <h2>What shall we build?</h2>
          {!!git?.files?.length && <small>{git.files.length} changed files</small>}
          <div>
            {Object.entries({
              "Review changes": "Review the current changes and flag regressions.",
              "Fix failing tests": "Inspect the latest test failures and fix their causes.",
              "Explain project": "Explain this project's architecture and entry points.",
              "Continue work": "Inspect unfinished tasks and suggest the next step.",
            }).map(([label, text]) => (
              <button key={label} onClick={() => insert(text)}>
                {label}
              </button>
            ))}
          </div>
          {git?.files?.slice(0, 3).map((f) => (
            <button key={f.path} onClick={() => mention(f.path)}>
              {f.path}
            </button>
          ))}
          {other.slice(0, 2).map((s) => (
            <button key={s.id} onClick={() => dispatch({ type: "select", id: s.id })}>
              Resume · {s.title}
            </button>
          ))}
        </section>
      )}
      {options.rail && events.length > 2 && (
        <nav className="desk-map" aria-label="Conversation minimap">
          {events
            .filter((_, i) => i % Math.ceil(events.length / 90) === 0)
            .map((e) => (
              <button
                key={e.id}
                data-type={e.type}
                title={e.type + " · " + e.label}
                aria-label={e.type + " · " + e.label}
                onClick={() => {
                  jump(e.id);
                  if ((header.current?.clientWidth ?? 0) < 850 || wide) show(null);
                }}
              />
            ))}
          <i style={{ top: progress + "%" }} />
        </nav>
      )}
      {page && (
        <aside
          ref={inspector}
          className="desk-side"
          aria-label="Chat inspector"
          data-wide={wide || undefined}
        >
          {!wide && (
            <button
              aria-label="Resize inspector"
              className="desk-resize"
              title="Drag or use arrow keys to resize"
              onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
              onPointerMove={(e) => {
                if (e.currentTarget.hasPointerCapture(e.pointerId))
                  change({
                    panelWidth: Math.min(
                      900,
                      Math.max(
                        320,
                        Math.round(
                          (header.current?.getBoundingClientRect().right ?? 0) - e.clientX,
                        ),
                      ),
                    ),
                  });
              }}
              onKeyDown={(e) => {
                if (["ArrowLeft", "ArrowRight"].includes(e.key)) {
                  e.preventDefault();
                  change({
                    panelWidth: Math.max(
                      320,
                      Math.min(900, options.panelWidth + (e.key === "ArrowLeft" ? 20 : -20)),
                    ),
                  });
                }
              }}
            />
          )}
          <div className="desk-row">
            <strong>{page}</strong>
            <button onClick={() => setWide(!wide)}>{wide ? "Narrow" : "Expand panel"}</button>
            <button aria-label="Close inspector" onClick={() => show(null)}>
              ×
            </button>
          </div>
          <nav className="desk-tabs" aria-label="Inspector views">
            {destinations.map(({ label, views, icon: Icon }) => (
              <button
                type="button"
                key={label}
                aria-label={label}
                title={label}
                aria-pressed={group?.label === label}
                onClick={() => show(views[0]!)}
              >
                <Icon />
                <span>{label}</span>
              </button>
            ))}
          </nav>
          <div className="desk-pane-content" key={page} data-view={page}>
            <nav className="desk-row inspector-pages" aria-label="Related views">
              {group?.views.map((view) => (
                <button
                  type="button"
                  key={view}
                  aria-pressed={view === page}
                  onClick={() => show(view)}
                >
                  {view}
                </button>
              ))}
            </nav>
            <p className="desk-help">
              {page === "Memory" && session.chatLibrary?.temporary
                ? "Memory is disabled for temporary chats. The conversation stays in this workspace."
                : inspectorHelp[page]}
            </p>
            {page === "Inbox" && (
              <Inbox session={session} close={() => show(null)} insert={insert} />
            )}
            {page === "Review" && <ChangeReview session={session} insert={insert} />}
            {page === "Memory" && <Knowledge session={session} insert={insert} jump={jump} />}
            {page === "Plan" && <TeamPlan session={session} insert={insert} />}
            {page === "Trust" && <Trust session={session} insert={insert} jump={jump} />}
            {page === "Commands" && (
              <>
                <input
                  aria-label="Search chat commands"
                  ref={searchBox}
                  placeholder="Search chat commands"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && commands[0]) {
                      show(null);
                      commands[0][1]();
                    }
                  }}
                />
                {!commands.length && <p>No matching commands. Try a shorter search.</p>}
                {commands.map(([label, fn]) => (
                  <button
                    className="chat-result"
                    key={label}
                    onClick={() => {
                      show(null);
                      fn();
                    }}
                  >
                    {label}
                  </button>
                ))}
              </>
            )}
            {page === "Outline" && (
              <>
                <div className="desk-row">
                  <button onClick={actions.Bookmarks}>Bookmarks · {marks.length}</button>
                  <button onClick={actions.Navigate}>Branches & search</button>
                </div>
                <small>Alt + Shift + ↑ / ↓ to jump</small>
                <ChapterList
                  insert={insert}
                  session={session}
                  jump={(id) => {
                    jump(id);
                    if ((header.current?.clientWidth ?? 0) < 850 || wide) show(null);
                  }}
                />
                <select
                  aria-label="Filter events"
                  value={eventType}
                  onChange={(e) => filterEvents(e.target.value)}
                >
                  <option value="">All events</option>
                  {[
                    "Prompt",
                    "Steer",
                    "Change",
                    "Command",
                    "Error",
                    "Decision",
                    "Approval",
                    "Bookmark",
                    "Compaction",
                  ].map((label) => (
                    <option key={label}>{label}</option>
                  ))}
                </select>
                {eventType && !events.some((e) => e.type === eventType) && (
                  <p>No matching events.</p>
                )}
                {events
                  .filter((e) => !eventType || e.type === eventType)
                  .map((e) => (
                    <button
                      className="chat-result"
                      key={e.id}
                      onClick={() => {
                        jump(e.id);
                        if ((header.current?.clientWidth ?? 0) < 850 || wide) show(null);
                      }}
                    >
                      <b>{e.type}</b> · {plainText(e.label)}
                      {e.label.length === 120 ? "…" : ""}
                    </button>
                  ))}
                {!events.length && <p>Your prompts and important events will appear here.</p>}
              </>
            )}
            {page === "Agents" && <AgentBoard session={session} peers={peers} insert={insert} />}
            {page === "Files" && (
              <>
                <h4>
                  {branch || "Workspace"} · {changedPaths.length}{" "}
                  {changedPaths.length === 1 ? "file" : "files"}
                </h4>
                {changedPaths.map((path) => (
                  <article className="desk-file" key={path}>
                    <button
                      className="desk-file-path"
                      title={path}

                      onClick={() => open(path)}
                    >
                      <FileLabel path={path} />
                    </button>
                    <div className="desk-row">
                      <FileActions path={path} sessionId={session.id} />
                      <button
                        draggable
                        onDragStart={(e) => dragContext(e.dataTransfer, "@" + path)}
                        onClick={() => mention(path)}
                      >
                        Mention
                      </button>
                    </div>
                  </article>
                ))}
                {git === null ? (
                  <p role="status">
                    Git status is unavailable. Only files from the latest turn are shown.
                  </p>
                ) : (
                  !changedPaths.length && (
                    <p role="status">
                      {git
                        ? "No changed files in the latest turn or workspace."
                        : "Checking workspace changes…"}
                    </p>
                  )
                )}
              </>
            )}
            {page === "Artefacts" && sessionShowsBrowser(session) && (
              <LiveBrowser key={session.id} session={session} />
            )}
            {page === "Artefacts" &&
              (item ? (
                <ArtifactView
                  key={item.id}
                  sessionId={session.id}
                  item={item}
                  items={items}
                  choose={choose}
                  insert={insert}
                  open={open}
                />
              ) : (
                <p>Code blocks and images from replies will appear here.</p>
              ))}
            {page === "Context" && (
              <>
                <h4>Prompt and attachments</h4>
                <strong>{usage}</strong>
                {projectId && (
                  <details>
                    <summary>Project instructions</summary>
                    <small>Shared project context · {projectPath}</small>
                    {projectText === undefined ? (
                      <button
                        onClick={async () => {
                          try {
                            const original = await projectFile(projectId);
                            setProjectOriginal(original);
                            setProjectText(original);
                          } catch (e) {
                            setNote(String(e));
                          }
                        }}
                      >
                        Load project instructions
                      </button>
                    ) : (
                      <>
                        <textarea
                          aria-label="Project instructions"
                          value={projectText}
                          onChange={(e) => setProjectText(e.target.value)}
                        />
                        <button
                          disabled={projectOriginal === projectText}
                          onClick={async () => {
                            try {
                              if ((await projectFile(projectId)) !== projectOriginal)
                                throw Error(
                                  "The project instructions changed. Reopen the panel to review them.",
                                );
                              await api.projectContextWrite(projectId, projectPath, projectText);
                              setProjectOriginal(projectText);
                              setNote("Project instructions saved.");
                            } catch (e) {
                              setNote(String(e));
                            }
                          }}
                        >
                          Save for project
                        </button>
                      </>
                    )}
                  </details>
                )}
                {!!git?.files?.length && <h4>Mention a changed file</h4>}
                {git?.files?.slice(0, 3).map((f) => (
                  <button
                    className="desk-file-path"
                    title={f.path}
                    aria-description="Mention changed file"
                    key={f.path}
                    onClick={() => mention(f.path)}
                  >
                    <FileLabel path={f.path} />
                  </button>
                ))}
                {session.compactSummary && (
                  <details>
                    <summary>
                      Retained conversation summary · {session.compactSummary.source}
                    </summary>
                    <p>{session.compactSummary.body}</p>
                  </details>
                )}
                <button onClick={actions.Context}>Pins, token breakdown and outgoing text</button>
                {files.map((f, i) => (
                  <small key={i}>
                    {f.name} · {Math.ceil(f.size / 1024)} KB{" "}
                    {files.slice(0, i).some((x) => x.name === f.name && x.size === f.size)
                      ? " · Possible duplicate"
                      : f.size > 1024 * 1024
                        ? " · Large attachment"
                        : ""}
                  </small>
                ))}
                {extra.includes("Pinned file @") && (
                  <>
                    <button onClick={() => void check()}>Check pinned files</button>
                    {Object.keys(modified).map((p) => (
                      <small key={p}>
                        {p} · {modified[p]}
                      </small>
                    ))}
                    {stale.map((p) => (
                      <strong key={p}>Changed or unavailable · {p}</strong>
                    ))}
                  </>
                )}
                <label>
                  Persistent session instructions
                  <textarea
                    value={instructions}
                    onChange={(e) => setInstructions(e.target.value)}
                  />
                </label>
                <button
                  onClick={async () => {
                    try {
                      dispatch({
                        type: "session",
                        session: await api.patchSession(session.id, {
                          instructions: instructions || null,
                        }),
                      });
                      setNote("Instructions saved.");
                    } catch (e) {
                      setNote(String(e));
                    }
                  }}
                >
                  Save instructions
                </button>
                <h4>Conversation excerpts · {picked.length} selected</h4>
                {!rows.length && <small>Messages will appear here once you start chatting.</small>}
                {rows.length > 0 && (
                  <div className="desk-excerpts">
                    {rows.map((m) => (
                      <label key={m.id}>
                        <input
                          type="checkbox"
                          checked={picked.includes(m.id)}
                          onChange={(e) =>
                            setPicked(
                              e.target.checked
                                ? [...picked, m.id]
                                : picked.filter((id) => id !== m.id),
                            )
                          }
                        />
                        <span>
                          <b>{m.role === "user" ? "You" : "Agent"}</b> · {m.content.slice(0, 80)}
                          {m.content.length > 80 ? "…" : ""}
                        </span>
                      </label>
                    ))}
                  </div>
                )}
                <button
                  disabled={!picked.length}
                  onClick={() =>
                    download(
                      session.title + "-selected.md",
                      transcript(
                        {
                          ...session,
                          messages: session.messages.filter((m) => picked.includes(m.id)),
                        },
                        "md",
                      ),
                    )
                  }
                >
                  Export selected excerpts
                </button>
                <button
                  disabled={!picked.length}
                  onClick={async () => {
                    try {
                      setNote("Summarising…");
                      const prompt =
                        "Summarise the selected excerpts for a new conversation. Preserve decisions, actions and outstanding questions.\n" +
                        rows
                          .filter((m) => picked.includes(m.id))
                          .map((m) => m.role + " · " + m.content)
                          .join("\n");
                      const answer = await api.discuss(
                        session.id,
                        { model: session.model, providerId: session.providerId, prompt },
                        AbortSignal.timeout(125000),
                      );
                      insert(answer.text);
                      setNote("Summary added to draft.");
                    } catch (e) {
                      setNote(String(e));
                    }
                  }}
                >
                  Summarise selected with {session.model}
                </button>
                <small>
                  Selected text goes to this provider. Charges may apply. History stays intact.
                </small>
              </>
            )}
            {page === "Settings" && (
              <>
                <h4>Sending and shortcuts</h4>
                <label>
                  Send delay · {options.grace} seconds
                  <input
                    type="range"
                    min="0"
                    max="10"
                    value={options.grace}
                    onChange={(e) => change({ grace: Number(e.target.value) })}
                  />
                </label>
                <label>
                  Commands shortcut (Ctrl/⌘ + key)
                  <select
                    value={options.shortcut}
                    onChange={(e) => change({ shortcut: e.target.value })}
                  >
                    {["k", "j", "u", "."].map((x) => (
                      <option key={x} value={x}>
                        {x.toUpperCase()}
                      </option>
                    ))}
                  </select>
                </label>
                <h4>Reading preferences</h4>
                <label>
                  Reading width · {options.width}px
                  <input
                    type="range"
                    min="480"
                    max="1350"
                    value={options.width}
                    onChange={(e) => change({ width: Number(e.target.value) })}
                  />
                </label>
                <label>
                  Text size · {options.size}px
                  <input
                    type="range"
                    min="13"
                    max="22"
                    value={options.size}
                    onChange={(e) => change({ size: Number(e.target.value) })}
                  />
                </label>
                <label>
                  Message tint{" "}
                  <select value={options.tint} onChange={(e) => change({ tint: e.target.value })}>
                    {["Theme", "Blue", "Mint", "Neutral"].map((t) => (
                      <option key={t}>{t}</option>
                    ))}
                  </select>
                </label>
                <h4>Chat behaviour</h4>
                {(
                  [
                    ["advanced", "Show advanced composer controls"],
                    [
                      "restoreText",
                      "Save ordinary text drafts on this device (off clears saved drafts)",
                    ],
                    ["restoreFiles", "Save attachment drafts on this device"],
                    ["sticky", "Keep the latest prompt visible"],
                    ["followTheme", "Match system light and dark mode"],
                    ["enter", "Enter sends · otherwise Ctrl/⌘ + Enter"],
                    ["rail", "Show minimap"],
                    ["sound", "Completion chime"],
                  ] as const
                ).map(([k, label]) => (
                  <label key={k}>
                    <input
                      type="checkbox"
                      checked={options[k]}
                      onChange={() => change({ [k]: !options[k] })}
                    />
                    {label}
                  </label>
                ))}
                <h4>Export visible dialogue</h4>
                <div className="desk-row">
                  {["md", "json", "html"].map((kind) => (
                    <button
                      key={kind}
                      onClick={() =>
                        download(session.title + "." + kind, transcript(session, kind))
                      }
                    >
                      {kind.toUpperCase()}
                    </button>
                  ))}
                  <button
                    onClick={() => {
                      const frame = document.createElement("iframe");
                      frame.hidden = true;
                      frame.srcdoc = transcript(session, "html");
                      frame.onload = () => {
                        frame.contentWindow?.print();
                        setTimeout(() => frame.remove(), 30000);
                      };
                      document.body.append(frame);
                    }}
                  >
                    Print / PDF
                  </button>
                </div>
                <button onClick={() => panel({ kind: "context" })}>Density & activity</button>
              </>
            )}
            {note && <p role="status">{note}</p>}
          </div>
        </aside>
      )}
    </>
  );
}

function LiveBrowser({ session }: { session: AgentSession }) {
  const [watch, setWatch] = useState(false);
  return (
    <>
      <button type="button" aria-expanded={watch} onClick={() => setWatch(!watch)}>
        {watch ? "Close live preview" : "Watch browser"}
      </button>
      {watch && (
        <div className="chat-browser">
          <BrowserPane
            sessionId={session.id}
            overlay={null}
            browserControl={session.browserControl}
            watch
          />
        </div>
      )}
    </>
  );
}
