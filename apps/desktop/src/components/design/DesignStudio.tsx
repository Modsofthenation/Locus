import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api } from "@/lib/api";
import { StudioFrame } from "./StudioFrame";
import {
  apply,
  changedLocks,
  find,
  identify,
  key,
  label,
  layers,
  locks,
  properties,
  read,
  setStyle,
  sizes,
  suggestions,
  type Change,
} from "./studioModel";
import { fromScreenshot, imageData, suggest, regenerate } from "./studioAI";
import { exportSelection } from "./studioExport";
import "./studio.css";
import { workspace, removeBoard, type Artboard, type StudioWorkspace } from "./studioWorkspace";
import type { CanvasPaintInput } from "@/lib/canvasPaint";
import { StudioLive } from "./StudioLive";

type Board = Artboard & {
  past: string[];
  future: string[];
};
type Saved = { name: string; html: string };
function board(html: string, name: string, index: number): Board {
  return { name, html, x: 40 + index * 1510, y: 50, width: 1440, links: {}, past: [], future: [] };
}
function download(html: string, name: string) {
  const url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name + ".html";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function saved(name: string): Saved[] {
  try {
    return JSON.parse(localStorage.getItem(name) ?? "[]");
  } catch {
    return [];
  }
}
interface Props {
  paint: Omit<CanvasPaintInput, "html">;
  session: string;
  source: string;
  variants: { name: string; id: string }[];
  busy: boolean;
  close: () => void;
  save: (html: string) => Promise<void>;
}
export function DesignStudio(props: Props) {
  const [initial, loaded] = useState<StudioWorkspace | null>();
  const [failure, failed] = useState(false);
  useEffect(() => {
    let cancelled = false;
    workspace(props.session)
      .then((value) => {
        if (!cancelled) loaded(value ?? null);
      })
      .catch(() => {
        if (!cancelled) {
          failed(true);
          loaded(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [props.session]);
  if (initial === undefined) return null;
  return <StudioEditor {...props} initial={initial} failure={failure} />;
}

function StudioEditor({
  session,
  source,
  variants,
  busy,
  close,
  save,
  paint,
  initial,
  failure,
}: Props & { initial: StudioWorkspace | null; failure: boolean }) {
  const modal = useRef<HTMLDialogElement>(null),
    stage = useRef<HTMLDivElement>(null),
    ask = useRef<HTMLInputElement>(null);
  const [base] = useState(source);
  const original = useMemo(() => identify(read(base)), [base]);
  const diverged = !!initial && initial.source !== base;
  const [boards, setBoards] = useState<Board[]>(() => {
    if (!initial) return [board(original, "Original", 0)];
    const restored: Board[] = initial.boards.map((item) => ({ ...item, past: [], future: [] }));
    if (diverged) restored.push(board(original, "Latest canvas", restored.length));
    return restored;
  });
  const [index, activate] = useState(diverged ? boards.length - 1 : (initial?.index ?? 0));
  const [live, showLive] = useState(false);
  const revision = useRef(initial?.revision ?? "");
  const [status, setStatus] = useState(failure ? "Storage unavailable" : "Local draft");
  const queue = useRef(Promise.resolve());
  const b = boards[index];
  const [selection, select] = useState<string[]>([]);
  const [focus, reveal] = useState(0);
  const [theme, setTheme] = useState("auto"),
    [stress, test] = useState("Normal");
  const [responsive, devices] = useState(false),
    [override, device] = useState(0);
  const [scale, zoom] = useState(initial?.scale ?? 0.65),
    [sync, synchronize] = useState(true);
  const [space, pan] = useState(false),
    [simple, simplify] = useState(false),
    [play, prototype] = useState(false);
  const [left, toggleLeft] = useState(true),
    [right, toggleRight] = useState(true);
  const [query, search] = useState<string | null>(null);
  const [prompt, instruct] = useState(""),
    [scope, restrict] = useState(true);
  const [changes, review] = useState<Change[]>([]),
    [ignored, ignore] = useState<number[]>([]);
  const [divider, split] = useState(0);
  const [lockNotice, dismissLocks] = useState(() =>
    initial ? changedLocks(initial.source, base) : [],
  );
  const [error, warn] = useState(
      diverged
        ? "The canvas changed outside Studio. Your previous boards are preserved alongside the latest canvas."
        : "",
    ),
    [pending, wait] = useState("");
  const [library, store] = useState(() => saved("locus.studio.components"));
  const checkpoints = "locus.studio." + session;
  const [history, remember] = useState(() => saved(checkpoints));
  const [name, rename] = useState("");
  const [copied, copy] = useState("");
  const dragged = useRef("");
  const doc = useMemo(() => read(b.html), [b.html]);
  const id = selection.at(-1) ?? "";
  const el = find(doc, id);
  const chosen = useMemo(
    () => changes.filter((c, i) => !ignored.includes(i) && !c.blocked),
    [changes, ignored],
  );
  const highlights = useMemo(() => chosen.map((c) => c.id), [chosen]);
  const after = useMemo(
    () => (chosen.length ? apply(read(b.html), chosen, override) : b.html),
    [b.html, chosen, override],
  );
  const reviewing = changes.length > 0;
  const disabled = !!pending || reviewing || play || live;
  const persist = useMemo(
    () => (source: string) => {
      const write = queue.current.then(async () => {
        const result = await workspace(session, {
          source,
          index,
          scale,
          boards: boards.map(({ name, html, x, y, width, links }) => ({
            name,
            html,
            x,
            y,
            width,
            links,
          })),
          revision: revision.current,
        });
        revision.current = result!.revision;
      });
      queue.current = write.catch(() => {});
      return write;
    },
    [boards, index, scale, session],
  );
  useEffect(() => {
    if (failure || pending) return;
    let active = true;
    setStatus("Saving locally…");
    const timer = setTimeout(() => {
      persist(base)
        .then(() => {
          if (active) setStatus("Saved locally");
        })
        .catch((e) => {
          if (active) {
            setStatus("Unsaved");
            warn(String(e));
          }
        });
    }, 400);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [persist, base, pending, failure]);
  useEffect(() => {
    if (!initial) return;
    const first = initial.boards[initial.index];
    if (first)
      stage.current?.scrollTo(
        ((diverged ? 40 + initial.boards.length * 1510 : first.x) - 30) * initial.scale,
        (diverged ? 0 : first.y - 40) * initial.scale,
      );
  }, [initial, diverged]);
  const frames = responsive
    ? sizes.map((width, i) => ({ ...b, width, x: [40, 500, 1340][i], y: 50 }))
    : boards;
  const width = Math.max(...frames.map((v) => v.x + v.width)) + 80;
  const height = Math.max(...frames.map((v) => v.y)) + 960;
  const activeFrame = () =>
    stage.current?.querySelector<HTMLIFrameElement>('[data-current="true"] iframe');
  function update(changes: Partial<Board>, at = index) {
    setBoards((all) => all.map((v, i) => (i === at ? { ...v, ...changes } : v)));
  }
  function commit(html: string) {
    const next = read(html);
    select((prev) => prev.filter((k) => find(next, k)));
    if (html !== b.html) update({ html, past: [...b.past.slice(-19), b.html], future: [] });
  }
  function edit(fn: (node: HTMLElement, doc: Document) => void, target = id) {
    if (disabled) return;
    const next = read(b.html),
      node = find(next, target);
    if (!node) return;
    try {
      fn(node, next);
      commit(identify(next));
      warn("");
    } catch (e) {
      warn(String(e));
    }
  }
  function style(p: string, v: string) {
    edit((_, d) =>
      selection.forEach((k) => {
        const item = find(d, k);
        if (item) setStyle(item, p, v, override);
      }),
    );
  }
  function undo(redo = false) {
    if (disabled) return;
    const html = (redo ? b.future : b.past).at(-1);
    if (html)
      select((prev) => {
        const doc = read(html);
        return prev.filter((id) => find(doc, id));
      });
    if (html)
      update(
        redo
          ? { html, past: [...b.past, b.html], future: b.future.slice(0, -1) }
          : { html, past: b.past.slice(0, -1), future: [...b.future, b.html] },
      );
  }
  function pick(k: string, add = false) {
    select((prev) => (add ? (prev.includes(k) ? prev.filter((x) => x !== k) : [...prev, k]) : [k]));
  }
  function locate(k: string) {
    pick(k);
    reveal((n) => n + 1);
  }
  function fit() {
    const host = stage.current!;
    zoom(
      Math.min(1, Math.max(0.05, Math.min(host.clientWidth / width, host.clientHeight / height))),
    );
    host.scrollTo(0, 0);
  }
  function go(i: number) {
    activate(i);
    device(0);
    select([]);
    const target = boards[i];
    if (responsive) {
      stage.current?.scrollTo(0, 0);
      return;
    }
    if (target)
      stage.current?.scrollTo(
        Math.max(0, target.x - 30) * scale,
        Math.max(0, target.y - 40) * scale,
      );
  }
  function add(items: Saved[]) {
    device(0);
    const next = items.map((v, i) => board(identify(read(v.html)), v.name, boards.length + i));
    setBoards([...boards, ...next]);
    devices(false);
    activate(boards.length);
    select([]);
    requestAnimationFrame(() => stage.current?.scrollTo((next[0].x - 30) * scale, 0));
  }
  function saveLocal(component: boolean) {
    const item = {
      name: name.trim() || (component && el ? label(el) : b.name),
      html: component && el ? el.outerHTML : b.html,
    };
    const list = [item, ...(component ? library : history)].slice(0, 30);
    try {
      localStorage.setItem(
        component ? "locus.studio.components" : checkpoints,
        JSON.stringify(list),
      );
      (component ? store : remember)(list);
      rename("");
      warn("");
    } catch {
      warn("Local storage is full. Export your HTML instead.");
    }
  }
  function insert(html: string) {
    edit((node) => {
      const template = node.ownerDocument.createElement("template");
      template.innerHTML = html;
      for (const child of template.content.querySelectorAll("*")) {
        child.removeAttribute(key);
        child.removeAttribute("id");
      }
      node.after(template.content);
    });
  }
  async function run(status: string, task: () => Promise<void>) {
    if (pending) return;
    wait(status);
    warn("");
    try {
      await task();
    } catch (e) {
      warn(e instanceof Error ? e.message : String(e));
    } finally {
      wait("");
    }
  }
  function propose(text: string, critique = false) {
    if (disabled || (!text && !critique)) return;
    if (scope && selection.length && !el) {
      warn("Select an existing layer");
      return;
    }
    void run(critique ? "Reviewing live screenshot…" : "Designing…", async () => {
      const result = await suggest(session, b.html, scope ? selection : [], text, critique);
      review(result);
      ignore([]);
      split(0);
      toggleRight(true);
      simplify(false);
    });
  }
  function finish(accept: boolean) {
    if (accept) commit(after);
    review([]);
    ignore([]);
    split(0);
  }
  function directions() {
    void run("Exploring three directions…", async () => {
      const results = await Promise.all(
        ["Minimal", "Editorial", "Playful"].map(async (name) => {
          const edits = await suggest(
            session,
            b.html,
            scope ? selection : [],
            "Restyle in a " + name + " direction. " + prompt,
          );
          return { name, html: apply(read(b.html), edits, override) };
        }),
      );
      add(results);
    });
  }
  function replace(k: string, file: File) {
    if (disabled) return;
    void run("Reading image…", async () => {
      const data = await imageData(file);
      edit((node) => {
        if (node.localName === "img") {
          node.removeAttribute("srcset");
          node.setAttribute("src", data);
        } else {
          const img = node.ownerDocument.createElement("img");
          img.src = data;
          img.alt = file.name;
          img.style.maxWidth = "100%";
          node.append(img);
        }
      }, k);
    });
  }
  function move(k: string, mode: string, x: number, y: number, live: Document) {
    const node = live && find(live, k);
    if (!node) return;
    const css = live.defaultView!.getComputedStyle(node);
    edit((el) => {
      const change = (p: string, delta: number, min = 0) =>
        setStyle(
          el,
          p,
          Math.max(min, (parseFloat(css.getPropertyValue(p)) || 0) + delta) + "px",
          override,
        );
      if (mode === "resize") {
        change("width", x, 1);
        change("height", y, 1);
      } else if (mode === "padding") {
        change("padding-left", x);
        change("padding-top", y);
      } else {
        change("margin-left", x, -2400);
        change("margin-top", y, -2400);
      }
    }, k);
  }
  function arrange(distribute: boolean) {
    edit((_, d) => {
      const nodes = selection.map((k) => find(d, k)!);
      const parent = nodes[0].parentElement;
      if (!parent || nodes.some((node) => node.parentElement !== parent))
        throw Error("Choose siblings to align");
      if (distribute) {
        if (nodes.length !== parent.children.length)
          throw Error("Select all children to distribute");
        setStyle(parent, "display", "flex", override);
        setStyle(parent, "justify-content", "space-between", override);
      } else for (const item of nodes) setStyle(item, "align-self", "center", override);
    });
  }
  function textEdit(k: string) {
    const node = find(doc, k);
    if (!node || node.childElementCount || disabled) return;
    pick(k);
    toggleRight(true);
    simplify(false);
    requestAnimationFrame(() =>
      modal.current?.querySelector<HTMLTextAreaElement>("textarea")?.focus(),
    );
  }
  function focusAsk() {
    toggleRight(true);
    simplify(false);
    requestAnimationFrame(() => ask.current?.focus());
  }
  function syncScroll(frame: HTMLIFrameElement) {
    if (!sync || (!responsive && !reviewing)) return;
    const root = frame.contentDocument?.scrollingElement;
    if (!root || root.scrollHeight <= root.clientHeight) return;
    const ratio = root.scrollTop / (root.scrollHeight - root.clientHeight);
    stage.current?.querySelectorAll("iframe").forEach((other) => {
      const item = other.contentDocument?.scrollingElement;
      if (other !== frame && item) {
        const top = ratio * (item.scrollHeight - item.clientHeight);
        if (Math.abs(item.scrollTop - top) > 1) item.scrollTop = top;
      }
    });
  }
  function keyboard(e: KeyboardEvent) {
    if (e.type === "keyup") {
      if (e.code === "Space") pan(false);
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      e.stopImmediatePropagation();
      search(query === null ? "" : null);
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopImmediatePropagation();
      search(null);
      showLive(false);
      prototype(false);
      simplify(false);
      select([]);
      return;
    }
    if (/INPUT|TEXTAREA|SELECT/.test((e.target as Element)?.tagName)) return;
    if (e.code === "Space") {
      e.preventDefault();
      pan(true);
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      e.stopImmediatePropagation();
      undo(e.shiftKey);
    }
    if (e.key === "f") fit();

    if (e.key === "\\") simplify(!simple);
  }
  useEffect(() => {
    const dlg = modal.current!;
    dlg.showModal();
    return () => dlg.close();
  }, []);
  useEffect(() => {
    window.addEventListener("keydown", keyboard, true);
    window.addEventListener("keyup", keyboard, true);
    return () => {
      window.removeEventListener("keydown", keyboard, true);
      window.removeEventListener("keyup", keyboard, true);
    };
  });
  const commands: Record<string, () => void> = {
    "Fit boards (F)": fit,
    "Focus mode (\\)": () => simplify(!simple),
    "Toggle layers": () => toggleLeft(!left),
    "Toggle properties": () => toggleRight(!right),
    "Responsive previews": () => devices(!responsive),
    "Ask AI": focusAsk,
    "Duplicate artboard": () => add([{ html: b.html, name: b.name + " copy" }]),
    "Named checkpoint": () => saveLocal(false),
    Undo: () => undo(),
    Redo: () => undo(true),
    "Export board": () => download(b.html, b.name),
  };
  const toolbar =
    el && !disabled ? (
      <>
        <button onClick={focusAsk}>✦ Ask AI</button>
        {!el.childElementCount && <button onClick={() => textEdit(id)}>Edit</button>}
        <button
          aria-label="Bold text"
          onClick={() => style("font-weight", el.style.fontWeight === "700" ? "400" : "700")}
        >
          <b>B</b>
        </button>
        <input
          type="color"
          title="Text colour"
          aria-label="Text colour"
          onChange={(e) => style("color", e.target.value)}
        />
        <button
          onClick={() =>
            edit((n) => {
              if (n.dataset.locusLock) delete n.dataset.locusLock;
              else n.dataset.locusLock = "everything";
            })
          }
        >
          {el.dataset.locusLock ? "Unlock" : "Lock"}
        </button>
        <button onClick={() => insert(el.outerHTML)}>Duplicate</button>
        <button onClick={() => edit((n) => n.toggleAttribute("hidden"))}>Hide</button>
        <button onClick={() => edit((n) => n.remove())}>Delete</button>
      </>
    ) : null;
  return createPortal(
    <dialog
      aria-label="Design studio"
      ref={modal}
      className="design-studio"
      onCancel={(e) => e.preventDefault()}
    >
      <header>
        <strong>Design studio</strong>
        <small className="studio-save">{status}</small>
        <button
          aria-pressed={live}
          disabled={!!pending || play || reviewing}
          onClick={() => {
            showLive(!live);
            select([]);
          }}
        >
          Live preview
        </button>
        <button onClick={() => search("")}>Commands ⌘K</button>
        <button aria-pressed={left} onClick={() => toggleLeft(!left)}>
          Layers
        </button>
        <button aria-pressed={right} onClick={() => toggleRight(!right)}>
          Properties
        </button>
        <button aria-pressed={simple} onClick={() => simplify(!simple)}>
          Focus
        </button>
        <button disabled={disabled || !b.past.length} onClick={() => undo()}>
          Undo
        </button>
        <button disabled={disabled || !b.future.length} onClick={() => undo(true)}>
          Redo
        </button>
        <button disabled={disabled} onClick={() => add([{ name: b.name + " copy", html: b.html }])}>
          + Board
        </button>
        <button
          disabled={reviewing || !!pending || live}
          aria-pressed={play}
          onClick={() => {
            devices(false);
            prototype(!play);
          }}
        >
          Prototype
        </button>
        <button
          className="primary"
          disabled={busy || disabled || base !== source || lockNotice.length > 0}
          onClick={() =>
            void run("Saving…", async () => {
              if (!failure) await persist(base);
              await save(b.html);
              if (!failure) await persist(b.html);
              close();
            })
          }
        >
          Apply board
        </button>
        <button
          disabled={!!pending}
          onClick={() => {
            if (reviewing && !window.confirm("Close without applying the pending suggestions?"))
              return;
            if (failure || status === "Unsaved") {
              if (window.confirm("Local storage is unavailable. Close without saving the draft?"))
                close();
              return;
            }
            void run("Saving locally…", async () => {
              await persist(base);
              close();
            });
          }}
        >
          Close
        </button>
      </header>
      {lockNotice.length > 0 && (
        <output role="alert">
          Changes detected in previously locked layers ({lockNotice.slice(0, 5).join(", ")}). Check
          the preserved boards before applying.{" "}
          <button onClick={() => dismissLocks([])}>Dismiss</button>
        </output>
      )}
      {(error || pending || base !== source) && (
        <output role="status">
          {pending ||
            error ||
            "Live canvas changed. Export this draft or save a checkpoint before reopening Studio."}
        </output>
      )}
      <main>
        {left && !simple && (
          <aside>
            <h3>Artboards</h3>
            <div className="studio-board-name">
              <input
                disabled={disabled}
                aria-label="Artboard name"
                value={b.name}
                maxLength={60}
                onChange={(e) => update({ name: e.target.value })}
                onBlur={() => {
                  if (!b.name.trim()) update({ name: "Board " + (index + 1) });
                }}
              />
              <button
                disabled={disabled || boards.length === 1}
                title="Delete board"
                onClick={() => {
                  if (!window.confirm("Delete this board and links to it?")) return;
                  const remaining = removeBoard(boards, index);
                  setBoards(remaining);
                  activate(0);
                  select([]);
                  stage.current?.scrollTo(0, 0);
                }}
              >
                ×
              </button>
            </div>
            {boards.map((item, i) => (
              <button
                key={i}
                disabled={!!pending || reviewing || play}
                aria-pressed={index === i}
                onClick={() => go(i)}
              >
                {item.name}
              </button>
            ))}
            {variants.map((v) => (
              <button
                key={v.id}
                disabled={disabled}
                onClick={() =>
                  void run("Loading…", async () => {
                    const file = await api.workspaceFile(
                      session,
                      ".locus-variants/" + v.id + ".html",
                    );
                    if (!file.content) throw Error("Empty variant");
                    add([{ name: v.name, html: file.content }]);
                  })
                }
              >
                + {v.name}
              </button>
            ))}
            <h3>Layers</h3>
            {layers(doc).map((node) => {
              const k = node.getAttribute(key)!;
              let depth = 0;
              for (let p = node.parentElement; p && p !== doc.body; p = p.parentElement) depth++;
              return (
                <div
                  key={k}
                  className="studio-layer"
                  style={{ paddingLeft: Math.min(56, depth * 9) }}
                  draggable={!disabled}
                  onDragStart={() => {
                    dragged.current = k;
                  }}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    edit((to, d) => {
                      const from = find(d, dragged.current);
                      if (from && !from.contains(to)) to.before(from);
                    }, k);
                    dragged.current = "";
                  }}
                >
                  <button
                    aria-pressed={selection.includes(k)}
                    onClick={(e) => {
                      pick(k, e.shiftKey);
                      reveal((n) => n + 1);
                    }}
                  >
                    {node.dataset.locusLock ? "◆ " : ""}
                    {label(node)}
                  </button>
                  <button
                    title="Toggle visibility"
                    disabled={disabled}
                    onClick={() => edit((n) => n.toggleAttribute("hidden"), k)}
                  >
                    {node.hidden ? "○" : "●"}
                  </button>
                </div>
              );
            })}
          </aside>
        )}
        <section>
          <nav>
            <button
              onClick={() => {
                devices(!responsive);
                stage.current?.scrollTo(0, 0);
              }}
              aria-pressed={responsive}
              disabled={play}
            >
              Devices
            </button>
            <button disabled={live} aria-pressed={sync} onClick={() => synchronize(!sync)}>
              Sync scroll
            </button>
            <button onClick={() => zoom(Math.max(0.05, scale - 0.1))}>−</button>
            {Math.round(scale * 100)}%
            <button onClick={() => zoom(Math.min(3, scale + 0.1))}>+</button>
            <button onClick={fit}>Fit</button>
            {!live && (
              <>
                {" "}
                <select
                  aria-label="Theme preview"
                  value={theme}
                  onChange={(e) => setTheme(e.target.value)}
                >
                  {["auto", "dark", "light"].map((v) => (
                    <option key={v}>{v}</option>
                  ))}
                </select>
                <select
                  aria-label="Content preview"
                  value={stress}
                  onChange={(e) => test(e.target.value)}
                >
                  {["Normal", "Long text", "Empty", "Large list"].map((v) => (
                    <option key={v}>{v}</option>
                  ))}
                </select>
              </>
            )}
            <span>{live ? "Scripts enabled in sandbox" : "600 · 1024 px"}</span>
          </nav>
          <div
            className="studio-stage"
            ref={stage}
            onWheel={(e) => {
              if (e.ctrlKey || e.metaKey)
                zoom(Math.min(3, Math.max(0.05, scale - e.deltaY * 0.001)));
            }}
          >
            <div
              style={{
                width: width * scale,
                height: height * scale,
                position: "relative",
                overflow: "hidden",
              }}
            >
              <div style={{ transform: "scale(" + scale + ")", transformOrigin: "0 0" }}>
                {frames.map((v, i) => {
                  const current = responsive || i === index;
                  const frameProps = {
                    width: v.width,
                    scale,
                    theme,
                    stress,
                    highlights: current ? highlights : [],
                    selected: current && !play ? selection : [],
                    focus,
                    action: keyboard,
                    sync: syncScroll,
                    edit: current ? textEdit : () => {},
                    move,
                    drop: current
                      ? replace
                      : () => warn("Select this board before dropping an image"),
                    select: (k: string, add: boolean) => {
                      if (!current) {
                        if (disabled) return;
                        activate(i);
                      }
                      pick(k, add && current);
                    },
                  };
                  return (
                    <article key={i} data-current={current} style={{ left: v.x, top: v.y }}>
                      <button
                        className="studio-title"
                        onPointerDown={(e) => {
                          if (responsive || disabled) return;
                          const btn = e.currentTarget;
                          btn.setPointerCapture(e.pointerId);
                          btn.onpointermove = (ev) =>
                            update(
                              {
                                x: Math.max(0, v.x + (ev.clientX - e.clientX) / scale),
                                y: Math.max(0, v.y + (ev.clientY - e.clientY) / scale),
                              },
                              i,
                            );
                          btn.onlostpointercapture = () => {
                            btn.onpointermove = null;
                          };
                        }}
                        onClick={() => {
                          if (!disabled && !responsive) {
                            activate(i);
                            select([]);
                          }
                        }}
                      >
                        {v.name} · {v.width}px
                      </button>
                      {live && current ? (
                        <StudioLive paint={paint} html={v.html} width={v.width} />
                      ) : (
                        <StudioFrame
                          {...frameProps}
                          html={current ? after : v.html}
                          toolbar={current ? toolbar : null}
                          resize={
                            !responsive && current && !disabled
                              ? (w) => update({ width: w })
                              : undefined
                          }
                          linked={
                            play
                              ? (k) => {
                                  const target = v.links[k];
                                  if (target !== undefined) go(target);
                                }
                              : undefined
                          }
                        />
                      )}
                      {current && reviewing && (
                        <div
                          className="studio-before"
                          style={{ clipPath: "inset(0 " + (100 - divider) + "% 0 0)" }}
                        >
                          <StudioFrame {...frameProps} html={b.html} />
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            </div>
            {space && (
              <div
                className="studio-pan"
                onPointerDown={(e) => {
                  const host = stage.current!,
                    x = host.scrollLeft,
                    y = host.scrollTop,
                    n = e.currentTarget;
                  n.setPointerCapture(e.pointerId);
                  n.onpointermove = (ev) =>
                    host.scrollTo(x + e.clientX - ev.clientX, y + e.clientY - ev.clientY);
                  n.onlostpointercapture = () => {
                    n.onpointermove = null;
                  };
                }}
              />
            )}
          </div>
          <footer>
            Shift-click to select · Alt to measure · Space to pan · Red outlines flag overflow
            <div className="studio-map">
              {frames.map((v, i) => (
                <button
                  key={i}
                  title={v.name}
                  style={{
                    left: (v.x / width) * 100 + "%",
                    top: (v.y / height) * 100 + "%",
                    width: (v.width / width) * 100 + "%",
                    height: (860 / height) * 100 + "%",
                  }}
                  onClick={() => stage.current?.scrollTo(v.x * scale, v.y * scale)}
                />
              ))}
            </div>
          </footer>
        </section>
        {right && !simple && !live && (
          <aside>
            {reviewing ? (
              <>
                <h3>Review · {chosen.length} changes</h3>
                <label>
                  After ↔ Before
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={divider}
                    onChange={(e) => split(+e.target.value)}
                  />
                </label>
                <button className="primary" disabled={!chosen.length} onClick={() => finish(true)}>
                  Apply selected
                </button>
                <button onClick={() => finish(false)}>Reject all</button>
                {changes.map((c, i) => (
                  <div key={i} className="studio-change">
                    <button onClick={() => locate(c.id)}>{c.reason}</button>
                    <small>
                      {c.blocked ||
                        [c.text, ...Object.entries(c.styles ?? {}).map(([p, v]) => p + " " + v)]
                          .filter(Boolean)
                          .join(" · ")}
                    </small>
                    {!c.blocked && (
                      <button
                        onClick={() =>
                          ignore(
                            ignored.includes(i) ? ignored.filter((n) => n !== i) : [...ignored, i],
                          )
                        }
                      >
                        {ignored.includes(i) ? "Preview fix" : "Dismiss"}
                      </button>
                    )}
                  </div>
                ))}
              </>
            ) : (
              <fieldset disabled={disabled}>
                <h3>✦ Ask AI</h3>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    propose(prompt);
                  }}
                >
                  <input
                    ref={ask}
                    placeholder="Describe a change…"
                    value={prompt}
                    onChange={(e) => instruct(e.target.value)}
                  />
                  <button className="primary">Preview</button>
                </form>
                <label>
                  <input
                    type="checkbox"
                    disabled={!selection.length}
                    checked={scope && !!selection.length}
                    onChange={() => restrict(!scope)}
                  />
                  {selection.length ? "Only selection" : "Whole board"}
                </label>
                {el &&
                  suggestions(el).map((v) => (
                    <button key={v} onClick={() => propose(v)}>
                      {v}
                    </button>
                  ))}
                {el &&
                  selection.length === 1 &&
                  el.matches("div,section,main,article,header,footer,nav") && (
                    <button
                      disabled={!!override}
                      onClick={() =>
                        void run("Rebuilding section…", async () => {
                          const change = await regenerate(session, doc, id, prompt);
                          review([change]);
                          ignore([]);
                          split(0);
                        })
                      }
                    >
                      Regenerate section
                    </button>
                  )}
                <button title="Send three parallel model requests" onClick={directions}>
                  Explore 3 directions
                </button>
                <button
                  onClick={() =>
                    propose(
                      "Fix overflow and wrapping at 390px, 768px and 1440px. Use fluid sizing.",
                    )
                  }
                >
                  Fix responsive layout
                </button>
                <button
                  disabled={busy || base !== source || b.html !== original}
                  title="Send a screenshot of the saved design to your vision model"
                  onClick={() => propose("", true)}
                >
                  Critique live screenshot
                </button>
                <details>
                  <summary>Import reference</summary>Send a screenshot to your vision model to
                  create an editable board.
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f)
                        void run("Building reference…", async () =>
                          add([{ name: f.name, html: await fromScreenshot(session, f) }]),
                        );
                    }}
                  />
                </details>
                {el && (
                  <>
                    <h3>{selection.length > 1 ? selection.length + " selected" : label(el)}</h3>
                    <label>
                      AI lock
                      <select
                        value={el.dataset.locusLock ?? ""}
                        onChange={(e) =>
                          edit((n) => {
                            if (e.target.value) n.dataset.locusLock = e.target.value;
                            else delete n.dataset.locusLock;
                          })
                        }
                      >
                        <option value="">Unlocked</option>
                        {locks.map((v) => (
                          <option key={v}>{v}</option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Style scope
                      <select value={override} onChange={(e) => device(+e.target.value)}>
                        <option value="0">All sizes</option>
                        {sizes.map((v, i) => (
                          <option key={v} value={v}>
                            {["Phone", "Tablet", "Desktop"][i]}
                          </option>
                        ))}
                      </select>
                    </label>
                    {!el.childElementCount && !el.matches("img,input,hr,video,audio,canvas") && (
                      <textarea
                        key={id + el.textContent}
                        aria-label="Layer text"
                        defaultValue={el.textContent ?? ""}
                        onBlur={(e) => {
                          if (e.target.value !== el.textContent)
                            edit((n) => {
                              n.textContent = e.target.value;
                            });
                        }}
                      />
                    )}
                    {selection.length > 1 && (
                      <>
                        <button onClick={() => arrange(false)}>Align center</button>
                        <button onClick={() => arrange(true)}>Distribute</button>
                      </>
                    )}
                    <label>
                      Link to
                      <select
                        value={b.links[id] ?? ""}
                        onChange={(e) => {
                          const links = { ...b.links };
                          if (e.target.value) links[id] = +e.target.value;
                          else delete links[id];
                          update({ links });
                        }}
                      >
                        <option value="">None</option>
                        {boards.map((v, i) => (
                          <option key={i} value={i}>
                            {v.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <button onClick={() => copy(el.outerHTML)}>Copy section</button>
                    <button onClick={() => download(el.outerHTML, label(el))}>Export HTML</button>
                    <button
                      onClick={() =>
                        void run("Rendering selection…", async () => {
                          const frame = activeFrame()?.contentDocument;
                          const node = frame && find(frame, id);
                          if (!node) throw Error("Select a visible layer");
                          await exportSelection(node, label(el));
                        })
                      }
                    >
                      Export PNG
                    </button>
                    {"EyeDropper" in window && (
                      <button
                        onClick={() =>
                          void run("Pick a colour…", async () => {
                            const Picker = (
                              window as unknown as {
                                EyeDropper: new () => { open: () => Promise<{ sRGBHex: string }> };
                              }
                            ).EyeDropper;
                            style("color", (await new Picker().open()).sRGBHex);
                          })
                        }
                      >
                        Sample text colour
                      </button>
                    )}
                    <details open>
                      <summary>Properties</summary>
                      {properties.map((p) => {
                        const rule = doc.head.querySelector(
                          'style[data-locus-rule="' + id + "-" + override + "-" + p + '"]',
                        );
                        const value = override
                          ? (rule?.textContent
                              ?.split(p + ":")
                              .at(-1)
                              ?.split(" !important")[0] ?? "")
                          : el.style.getPropertyValue(p);
                        return (
                          <label key={id + p + value + override}>
                            {p}
                            <input
                              defaultValue={value}
                              placeholder={override ? "Override" : "Inherited"}
                              onBlur={(e) => {
                                if (e.target.value !== e.target.defaultValue)
                                  style(p, e.target.value);
                              }}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") e.currentTarget.blur();
                              }}
                            />
                          </label>
                        );
                      })}
                    </details>
                  </>
                )}
                <h3>Library & checkpoints</h3>
                <input placeholder="Name…" value={name} onChange={(e) => rename(e.target.value)} />
                <button onClick={() => saveLocal(false)}>Save checkpoint</button>
                <button disabled={!el} onClick={() => saveLocal(true)}>
                  Save component
                </button>
                {copied && (
                  <button disabled={!el} onClick={() => insert(copied)}>
                    Paste after selection
                  </button>
                )}
                {library.map((item, i) => (
                  <button key={i} disabled={!el} onClick={() => insert(item.html)}>
                    Insert {item.name}
                  </button>
                ))}
                {history.map((item, i) => (
                  <button key={i} onClick={() => add([item])}>
                    Restore {item.name}
                  </button>
                ))}
                <button onClick={() => download(b.html, b.name)}>Export board</button>
              </fieldset>
            )}
          </aside>
        )}
      </main>
      {query !== null && (
        <div className="studio-commands">
          <input
            autoFocus
            aria-label="Search commands"
            placeholder="Find a command…"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          {Object.entries(commands)
            .filter(([k]) => k.toLowerCase().includes(query.toLowerCase()))
            .map(([k, fn]) => (
              <button
                key={k}
                disabled={disabled}
                onClick={() => {
                  search(null);
                  fn();
                }}
              >
                {k}
              </button>
            ))}
          <button onClick={() => search(null)}>Close menu</button>
        </div>
      )}
    </dialog>,
    document.body,
  );
}
