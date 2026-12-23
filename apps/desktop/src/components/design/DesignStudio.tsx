import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { DesignComment, StudioComponent, StudioSnapshot } from "@locus/shared";
import { api } from "@/lib/api";
import { paintCanvasHtml } from "@/lib/canvasPaint";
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
  parentLayer,
  read,
  setStyle,
  sizes,
  suggestions,
  VIEW_HEIGHT,
  type Change,
} from "./studioModel";
import {
  agentPrompt,
  describeIssues,
  fromScreenshot,
  imageData,
  layerFor,
  regenerate,
  suggest,
  type DesignContext,
} from "./studioAI";
import { draftScreenshot, exportSelection } from "./studioExport";
import { auditDraft, filesPath, type StudioPaint } from "./studioAudit";
import { ColorInput, StudioProperties } from "./StudioProperties";
import { StudioChecks, StudioComments, StudioReviewChecks, StudioTokens } from "./StudioPanels";
import "./studio.css";
import {
  loadComponents,
  loadStudio,
  removeBoard,
  type Artboard,
  type LoadedStudio,
} from "./studioWorkspace";
import { StudioLive } from "./StudioLive";

type Board = Artboard & {
  past: string[];
  future: string[];
};
type Saved = StudioSnapshot;
const tabs = ["Design", "Checks", "Tokens", "Comments"] as const;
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
interface Props {
  paint: StudioPaint;
  session: string;
  source: string;
  variants: { name: string; id: string }[];
  busy: boolean;
  close: () => void;
  save: (html: string) => Promise<void>;
  /** Put text in this design's chat composer. */
  compose: (text: string) => void;
  pins: DesignComment[];
  comment: (selectors: string[], texts: string[], width: number) => Promise<void>;
  setPin: (pin: DesignComment, status: "open" | "resolved") => Promise<void>;
  deletePin: (id: string) => Promise<void>;
}
export function DesignStudio(props: Props) {
  const [initial, loaded] = useState<LoadedStudio>();
  const [failure, failed] = useState("");
  useEffect(() => {
    let cancelled = false;
    loadStudio(props.session)
      .then((value) => {
        if (!cancelled) loaded(value);
      })
      .catch((e) => {
        if (!cancelled) {
          failed(e instanceof Error ? e.message : String(e));
          loaded({ workspace: null, checkpoints: [] });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [props.session]);
  // The paint inputs are rebuilt on every chat message. Frames should reload only on a real change.
  const { session, systems, palette, paletteOff } = props.paint;
  const { id, kind, designSystemId, designTune } = session;
  const inputs = JSON.stringify({
    session: {
      id,
      kind,
      designSystemId,
      designTune,
      palette: session.palette,
      paletteOff: session.paletteOff,
    },
    systems,
    palette,
    paletteOff,
  });
  const paint = useMemo(() => JSON.parse(inputs) as StudioPaint, [inputs]);
  if (!initial) return null;
  return <StudioEditor {...props} paint={paint} loaded={initial} failure={failure} />;
}

function StudioEditor({
  session,
  source,
  variants,
  busy,
  close,
  save,
  paint,
  compose,
  pins,
  comment,
  setPin,
  deletePin,
  loaded,
  failure,
}: Props & { loaded: LoadedStudio; failure: string }) {
  const initial = loaded.workspace;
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
  const [status, setStatus] = useState(failure ? "Saving unavailable" : "Draft");
  const queue = useRef(Promise.resolve());
  const b = boards[index];
  const [selection, select] = useState<string[]>([]);
  const [focus, reveal] = useState(0);
  const [theme, setTheme] = useState("auto"),
    [stress, test] = useState("Normal");
  const [responsive, devices] = useState(false),
    [override, device] = useState(0);
  const [scale, zoom] = useState(initial?.scale ?? 0.65),
    [heights, measure] = useState<Record<string, number>>({});
  const [space, pan] = useState(false),
    [simple, simplify] = useState(false),
    [play, prototype] = useState(false);
  const [left, toggleLeft] = useState(true),
    [right, toggleRight] = useState(true);
  const [query, search] = useState<string | null>(null);
  const [prompt, instruct] = useState(""),
    [scope, restrict] = useState(true);
  const [tab, open] = useState<(typeof tabs)[number]>("Design");
  const [capture, attach] = useState(false);
  const [stuck, offer] = useState("");
  const [editing, type] = useState({ frame: 0, n: 0 });
  const [inspected, inspect] = useState<{ id: string; values: Record<string, string> }>();
  const [changes, review] = useState<Change[]>([]),
    [ignored, ignore] = useState<number[]>([]);
  const [divider, split] = useState(0);
  const [lockNotice, dismissLocks] = useState(() =>
    initial ? changedLocks(initial.source, base) : [],
  );
  const [error, warn] = useState(
      diverged
        ? "The canvas changed outside Studio. Your previous boards are preserved alongside the latest canvas."
        : failure
          ? "Drafts cannot be saved: " + failure
          : "",
    ),
    [pending, wait] = useState("");
  const [library, store] = useState<StudioComponent[]>([]);
  const [history, remember] = useState<Saved[]>(loaded.checkpoints);
  const [name, rename] = useState("");
  const [copied, copy] = useState("");
  const dragged = useRef("");
  const burst = useRef("");
  const nudged = useRef({ x: 0, y: 0, timer: 0, keys: [] as string[] });
  useEffect(() => {
    let active = true;
    loadComponents()
      .then((list) => {
        if (active) store(list);
      })
      .catch((e) => {
        if (active) warn("Components are unavailable: " + (e instanceof Error ? e.message : e));
      });
    return () => {
      active = false;
    };
  }, []);
  const files = location.origin + filesPath(session);
  const render = useCallback((html: string) => paintCanvasHtml({ ...paint, html }), [paint]);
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
        const result = await api.saveDesignStudio(session, {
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
          checkpoints: history,
          revision: revision.current,
        });
        revision.current = result.revision;
        loaded.migrated?.();
      });
      queue.current = write.catch(() => {});
      return write;
    },
    [boards, index, scale, session, history, loaded],
  );
  useEffect(() => {
    if (failure || pending) return;
    let active = true;
    setStatus("Saving…");
    const timer = setTimeout(() => {
      persist(base)
        .then(() => {
          if (active) setStatus("Saved");
        })
        .catch((e) => {
          if (active) {
            setStatus("Unsaved");
            warn(e instanceof Error ? e.message : String(e));
          }
        });
    }, 600);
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
  const slot = (i: number) => (responsive ? "size" : "board") + i;
  const tall = (i: number) => (live ? VIEW_HEIGHT : (heights[slot(i)] ?? VIEW_HEIGHT));
  const height = Math.max(...frames.map((v, i) => v.y + tall(i))) + 100;
  // With three sizes on screen, read values from the one being edited, or desktop.
  const primary = responsive ? (override ? sizes.indexOf(override) : 2) : index;
  const activeFrame = () =>
    stage.current?.querySelector<HTMLIFrameElement>('[data-primary="true"] iframe');
  function update(changes: Partial<Board>, at = index) {
    setBoards((all) => all.map((v, i) => (i === at ? { ...v, ...changes } : v)));
  }
  /** Edits with the same `merge` label in a row, such as a colour drag, share one undo step. */
  function commit(html: string, merge = "") {
    const next = read(html);
    select((prev) => prev.filter((k) => find(next, k)));
    if (html === b.html) return;
    const same = merge && burst.current === merge && b.past.length;
    burst.current = merge;
    update({ html, past: same ? b.past : [...b.past.slice(-19), b.html], future: [] });
  }
  function edit(fn: (node: HTMLElement, doc: Document) => void, target = id, merge = "") {
    if (disabled) return;
    const next = read(b.html),
      node = find(next, target);
    if (!node) return;
    try {
      fn(node, next);
      commit(identify(next), merge);
      warn("");
    } catch (e) {
      warn(String(e));
    }
  }
  function style(p: string, v: string, merge = "") {
    edit(
      (_, d) =>
        selection.forEach((k) => {
          const item = find(d, k);
          if (item) setStyle(item, p, v, override);
        }),
      id,
      merge && [merge, override, ...selection].join(" "),
    );
  }
  function showLiveStyle(p: string, v: string) {
    const page = activeFrame()?.contentDocument;
    if (page?.body && !disabled)
      for (const k of selection) find(page, k)?.style.setProperty(p, v, "important");
  }
  function removeSelection() {
    edit((_, d) => selection.forEach((k) => find(d, k)?.remove()));
  }
  function copySelection() {
    copy(
      selection
        .map((k) => find(doc, k))
        .filter(
          (node) =>
            node &&
            !selection.some((k) => k !== node.getAttribute(key) && find(doc, k)?.contains(node)),
        )
        .map((node) => node!.outerHTML)
        .join("\n"),
    );
  }
  function selectParent() {
    const parent = parentLayer(doc, id);
    if (parent) locate(parent);
  }
  function undo(redo = false) {
    if (disabled) return;
    burst.current = "";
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
  function fit(all = true) {
    const host = stage.current!;
    const wide = host.clientWidth / (all || responsive ? width : b.width + 80);
    const next = Math.min(
      1,
      Math.max(0.05, all ? Math.min(wide, host.clientHeight / height) : wide),
    );
    zoom(next);
    requestAnimationFrame(() =>
      all || responsive ? host.scrollTo(0, 0) : host.scrollTo((b.x - 40) * next, (b.y - 40) * next),
    );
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
  function checkpoint() {
    remember([{ name: name.trim() || b.name, html: b.html }, ...history].slice(0, 30));
    rename("");
  }
  function saveComponent() {
    if (!el) return;
    const item = { name: name.trim() || label(el), html: el.outerHTML };
    void run("Saving component…", async () => {
      store((await api.addStudioComponent(item)).components);
      rename("");
    });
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
    offer("");
    try {
      await task();
    } catch (e) {
      warn(e instanceof Error ? e.message : String(e));
    } finally {
      wait("");
    }
  }
  /** An AI request. If it fails, offer to hand the same instruction to the design agent. */
  async function think(status: string, instruction: string, task: () => Promise<void>) {
    await run(status, async () => {
      try {
        await task();
      } catch (e) {
        offer(agentPrompt(doc, scope ? selection : [], instruction));
        throw e;
      }
    });
  }
  async function context(more: DesignContext = {}): Promise<DesignContext> {
    const page = activeFrame()?.contentDocument;
    return {
      live: page,
      paint,
      ...more,
      ...(page?.body && (capture || more.critique)
        ? { screenshot: await draftScreenshot(page) }
        : {}),
    };
  }
  function present(result: Change[]) {
    review(result);
    ignore([]);
    split(0);
    toggleRight(true);
    simplify(false);
  }
  function propose(text: string, more: DesignContext = {}, targets = scope ? selection : []) {
    if (disabled || (!text && !more.critique)) return;
    if (targets.length && !el) {
      warn("Select an existing layer");
      return;
    }
    void think(
      more.critique ? "Reviewing this board…" : "Designing…",
      text || "Critique this design and fix the problems you find.",
      async () => present(await suggest(session, b.html, targets, text, await context(more))),
    );
  }
  function fixResponsive() {
    if (disabled) return;
    const text = "Fix overflow, wrapping and small tap targets at 390px, 768px and 1440px.";
    void think("Checking three sizes…", text, async () => {
      const audits = await Promise.all(
        sizes.map(async (width) => ({
          width,
          issues: (await auditDraft(b.html, width, paint)).filter((issue) =>
            ["overflow", "target"].includes(issue.kind),
          ),
        })),
      );
      const found = describeIssues(b.html, audits);
      const more = await context({ breakpointsOnly: true });
      present(
        await suggest(
          session,
          b.html,
          scope ? selection : [],
          text + (found ? "\nMeasured problems:\n" + found : ""),
          more,
        ),
      );
    });
  }
  function blocked() {
    if (busy) return "Wait for the agent to finish";
    if (base !== source) return "The canvas changed. Reopen Studio first.";
    if (lockNotice.length) return "Check the locked layers first";
    return "";
  }
  /** Write the active board to the canvas, then close. */
  function applyBoard(then?: () => Promise<void> | void) {
    const reason = blocked();
    if (reason) {
      warn(reason);
      return;
    }
    void run("Applying…", async () => {
      if (!failure) await persist(base);
      if (b.html !== source) await save(b.html);
      if (!failure) await persist(b.html);
      await then?.();
      close();
    });
  }
  function askAgent(text: string) {
    applyBoard(() => compose(text));
  }
  function focusOn(selector: string) {
    const target = layerFor(doc, selector);
    if (target) locate(target);
    else warn("That element is not on this board");
  }
  function finish(accept: boolean) {
    if (accept) commit(after);
    review([]);
    ignore([]);
    split(0);
  }
  function directions() {
    const text = "Restyle this design. " + prompt;
    void think("Exploring three directions…", text, async () => {
      const shared = await context();
      const results = await Promise.all(
        ["Minimal", "Editorial", "Playful"].map(async (name) => {
          const edits = await suggest(
            session,
            b.html,
            scope ? selection : [],
            "Restyle in a " + name + " direction. " + prompt,
            shared,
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
  function nudge(x: number, y: number) {
    const page = activeFrame()?.contentDocument;
    if (disabled || !page?.body || !el) return;
    const same = nudged.current.keys.join() === selection.join();
    if (nudged.current.keys.length && !same) {
      clearTimeout(nudged.current.timer);
      landed.current();
    }
    const total = nudged.current;
    total.keys = selection;
    total.x += x;
    total.y += y;
    for (const k of selection) {
      const node = find(page, k);
      if (node) node.style.translate = total.x + "px " + total.y + "px";
    }
    // Keep a run of key presses fluid, then write it once.
    clearTimeout(total.timer);
    total.timer = window.setTimeout(() => landed.current(), 220);
  }
  const landed = useRef(() => {});
  useEffect(() => {
    landed.current = () => {
      // The layers that were moved, even if another one has been selected since.
      const { x, y, keys } = nudged.current;
      nudged.current = { x: 0, y: 0, timer: 0, keys: [] };
      const page = activeFrame()?.contentDocument;
      if (!page?.defaultView || (!x && !y)) return;
      const view = page.defaultView;
      edit((_, d) => {
        for (const k of keys) {
          const node = find(page, k),
            item = find(d, k);
          if (!node || !item) continue;
          const css = view.getComputedStyle(node);
          for (const [prop, by] of [
            ["margin-left", x],
            ["margin-top", y],
          ] as const)
            if (by)
              setStyle(
                item,
                prop,
                (parseFloat(css.getPropertyValue(prop)) || 0) + by + "px",
                override,
              );
        }
      }, keys[0]);
    };
  });
  function textEdit(k: string, frame = primary) {
    const node = find(doc, k);
    if (!node || node.childElementCount || disabled) return;
    if (stress !== "Normal") {
      warn("Switch test content back to Normal to edit text");
      return;
    }
    pick(k);
    type(({ n }) => ({ frame, n: n + 1 }));
  }
  function focusAsk() {
    toggleRight(true);
    simplify(false);
    open("Design");
    requestAnimationFrame(() => ask.current?.focus());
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
    const target = e.target as HTMLElement | null;
    const command = e.metaKey || e.ctrlKey;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (query !== null) {
        search(null);
        return;
      }
      if (/INPUT|TEXTAREA|SELECT/.test(target?.tagName ?? "")) {
        target?.blur();
        return;
      }
      showLive(false);
      prototype(false);
      simplify(false);
      select([]);
      return;
    }
    if (query !== null || /INPUT|TEXTAREA|SELECT/.test(target?.tagName ?? "")) return;
    const control = target?.closest?.(".design-studio :is(button, summary)");
    if (e.code === "Space") {
      // Space presses the button a keyboard user is on. After a mouse click it still pans.
      if (control?.matches(":focus-visible")) return;
      e.preventDefault();
      pan(true);
      return;
    }
    const done = () => {
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    const letter = e.key.toLowerCase();
    if (command) {
      if (letter === "z") {
        done();
        undo(e.shiftKey);
      } else if (letter === "y") {
        done();
        undo(true);
      } else if (letter === "d" && el) {
        done();
        insert(el.outerHTML);
      } else if (letter === "c" && el) {
        done();
        copySelection();
      } else if (letter === "v" && copied) {
        done();
        if (el) insert(copied);
        else warn("Select the layer to paste after");
      }
      return;
    }
    if (e.key === "f") fit();
    if (e.key === "\\") simplify(!simple);
    if (!el || disabled) return;
    if (e.key === "Delete" || e.key === "Backspace") {
      done();
      removeSelection();
    } else if (e.key === "Enter" && e.shiftKey) {
      done();
      selectParent();
    } else if (e.key === "Enter" && !control) {
      done();
      textEdit(id);
    } else if (/^Arrow/.test(e.key)) {
      done();
      const by = e.shiftKey ? 10 : 1;
      nudge(
        e.key === "ArrowLeft" ? -by : e.key === "ArrowRight" ? by : 0,
        e.key === "ArrowUp" ? -by : e.key === "ArrowDown" ? by : 0,
      );
    }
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
    "Fit boards (F)": () => fit(),
    "Fit board width": () => fit(false),
    "Focus mode (\\)": () => simplify(!simple),
    "Toggle layers": () => toggleLeft(!left),
    "Toggle properties": () => toggleRight(!right),
    "Responsive previews": () => devices(!responsive),
    "Ask AI": focusAsk,
    "Duplicate artboard": () => add([{ html: b.html, name: b.name + " copy" }]),
    "Named checkpoint": checkpoint,
    "Select parent (Shift+Enter)": selectParent,
    ...Object.fromEntries(tabs.slice(1).map((v) => ["Show " + v.toLowerCase(), () => open(v)])),
    Undo: () => undo(),
    Redo: () => undo(true),
    "Export board": () => download(b.html, b.name),
  };
  const values = inspected?.id === id ? inspected.values : {};
  const toolbar =
    el && !disabled ? (
      <>
        <button onClick={focusAsk}>✦ Ask AI</button>
        {!el.childElementCount && <button onClick={() => textEdit(id)}>Edit</button>}
        <button
          aria-label="Bold text"
          onClick={() =>
            style("font-weight", +(values["font-weight"] ?? 400) >= 600 ? "400" : "700")
          }
        >
          <b>B</b>
        </button>
        <ColorInput
          label="Text colour"
          value={values.color ?? ""}
          live={(value) => showLiveStyle("color", value)}
          change={(value, merge) => style("color", value, merge)}
        />
        {parentLayer(doc, id) && (
          <button title="Select parent (Shift+Enter)" onClick={selectParent}>
            Parent
          </button>
        )}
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
        <button onClick={removeSelection}>Delete</button>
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
          disabled={disabled || !!blocked()}
          title={blocked()}
          onClick={() => applyBoard()}
        >
          Apply board
        </button>
        <button
          disabled={!!pending}
          onClick={() => {
            if (reviewing && !window.confirm("Close without applying the pending suggestions?"))
              return;
            if (failure || status === "Unsaved") {
              if (window.confirm("This draft is not saved. Close without saving it?")) close();
              return;
            }
            void run("Saving…", async () => {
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
            "Live canvas changed. Export this draft or save a checkpoint before reopening Studio."}{" "}
          {stuck && !pending && !!error && (
            <button disabled={!!blocked() || disabled} onClick={() => askAgent(stuck)}>
              Apply board & ask the agent instead
            </button>
          )}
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
                inspect(undefined);
                devices(!responsive);
                stage.current?.scrollTo(0, 0);
              }}
              aria-pressed={responsive}
              disabled={play}
            >
              Devices
            </button>
            <button onClick={() => zoom(Math.max(0.05, scale - 0.1))}>−</button>
            {Math.round(scale * 100)}%
            <button onClick={() => zoom(Math.min(3, scale + 0.1))}>+</button>
            <button onClick={() => fit()}>Fit</button>
            <button title="Fit the board width" onClick={() => fit(false)}>
              Width
            </button>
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
                    render,
                    files,
                    height: tall(i),
                    width: v.width,
                    scale,
                    theme,
                    stress,
                    highlights: current ? highlights : [],
                    selected: current && !play ? selection : [],
                    focus,
                    action: keyboard,
                    editing: current && editing.frame === i ? editing.n : 0,
                    edit: (k: string) => {
                      if (current) textEdit(k, i);
                    },
                    text: (k: string, value: string) =>
                      edit((n) => {
                        n.textContent = value;
                      }, k),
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
                    <article
                      key={i}
                      data-current={current}
                      data-primary={i === primary}
                      style={{ left: v.x, top: v.y }}
                    >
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
                      <div className="studio-board">
                        {live && current ? (
                          <StudioLive paint={paint} html={v.html} width={v.width} />
                        ) : (
                          <StudioFrame
                            {...frameProps}
                            html={current ? after : v.html}
                            sized={(h) =>
                              measure((all) =>
                                all[slot(i)] === h ? all : { ...all, [slot(i)]: h },
                              )
                            }
                            inspected={
                              i === primary ? (id, values) => inspect({ id, values }) : undefined
                            }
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
                      </div>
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
            Double-click text to edit · Shift-click to add · Arrows to nudge · Alt to measure ·
            Space to pan · Red outlines flag overflow
            <div className="studio-map">
              {frames.map((v, i) => (
                <button
                  key={i}
                  title={v.name}
                  style={{
                    left: (v.x / width) * 100 + "%",
                    top: (v.y / height) * 100 + "%",
                    width: (v.width / width) * 100 + "%",
                    height: (tall(i) / height) * 100 + "%",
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
                <StudioReviewChecks
                  before={b.html}
                  after={after}
                  width={responsive ? sizes[primary] : b.width}
                  paint={paint}
                />
                {changes.map((c, i) => (
                  <div key={i} className="studio-change">
                    <button onClick={() => locate(c.id)}>{c.reason}</button>
                    <small>
                      {c.blocked ||
                        [
                          c.text,
                          ...Object.entries(c.styles ?? {}).map(([p, v]) => p + " " + v),
                          ...Object.entries(c.responsive ?? {}).flatMap(([size, styles]) =>
                            Object.entries(styles).map(([p, v]) => size + ": " + p + " " + v),
                          ),
                        ]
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
              <>
                <div className="studio-tabs" role="tablist" aria-label="Studio panels">
                  {tabs.map((v) => (
                    <button key={v} role="tab" aria-selected={tab === v} onClick={() => open(v)}>
                      {v}
                    </button>
                  ))}
                </div>
                {tab === "Checks" && (
                  <StudioChecks
                    html={b.html}
                    width={responsive ? sizes[primary] : b.width}
                    paint={paint}
                    disabled={disabled}
                    focus={focusOn}
                    suggest={(issues) =>
                      propose(
                        "Fix these design check problems:\n" +
                          describeIssues(b.html, [{ width: b.width, issues }]),
                        {},
                        [],
                      )
                    }
                    ask={(issues) =>
                      askAgent(
                        "Fix these design check problems in index.html:\n" +
                          describeIssues(b.html, [{ width: b.width, issues }]),
                      )
                    }
                  />
                )}
                {tab === "Tokens" && (
                  <StudioTokens
                    html={b.html}
                    painted={!(paint.paletteOff ?? paint.session.paletteOff)}
                    disabled={disabled}
                    preview={(token, value) => {
                      const root = activeFrame()?.contentDocument?.documentElement;
                      if (value) root?.style.setProperty(token, value);
                      else root?.style.removeProperty(token);
                    }}
                    commit={(html) => commit(html)}
                  />
                )}
                {tab === "Comments" && (
                  <StudioComments
                    pins={pins}
                    selected={selection.length}
                    disabled={disabled || busy}
                    focus={focusOn}
                    comment={(note) =>
                      applyBoard(async () => {
                        const nodes = selection.flatMap((k) => find(doc, k) ?? []).slice(0, 12);
                        await comment(
                          nodes.map((n) => "[" + key + '="' + n.getAttribute(key) + '"]'),
                          nodes.map((n) => n.textContent?.trim().slice(0, 80) ?? ""),
                          b.width,
                        );
                        compose(agentPrompt(doc, selection, note));
                      })
                    }
                    reply={(pin) =>
                      askAgent("On " + pin.selector + (pin.text ? ` (${pin.text})` : "") + ": ")
                    }
                    status={(pin, status) =>
                      void run("Updating comment…", () => setPin(pin, status))
                    }
                    remove={(pin) => void run("Deleting comment…", () => deletePin(pin))}
                  />
                )}
              </>
            )}
            {!reviewing && tab === "Design" && (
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
                <button
                  type="button"
                  disabled={!prompt.trim() || !!blocked()}
                  title="Apply this board to the canvas and put the instruction in chat"
                  onClick={() => askAgent(agentPrompt(doc, scope ? selection : [], prompt))}
                >
                  Send to agent
                </button>
                <label>
                  <input
                    type="checkbox"
                    checked={capture}
                    onChange={(e) => attach(e.target.checked)}
                  />
                  Include a screenshot (needs a vision model)
                </label>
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
                        void think(
                          "Rebuilding section…",
                          "Rebuild this section. " + prompt,
                          async () =>
                            present([await regenerate(session, doc, id, prompt, await context())]),
                        )
                      }
                    >
                      Regenerate section
                    </button>
                  )}
                <button title="Send three parallel model requests" onClick={directions}>
                  Explore 3 directions
                </button>
                <button onClick={fixResponsive}>Fix responsive layout</button>
                <button
                  title="Send a screenshot of this board to your vision model"
                  onClick={() => propose("", { critique: true })}
                >
                  Critique this board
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
                    <button onClick={copySelection}>Copy section</button>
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
                    <h3>Properties</h3>
                    <StudioProperties
                      key={id + override}
                      computed={values}
                      explicit={(p) =>
                        override
                          ? (doc.head
                              .querySelector(
                                'style[data-locus-rule="' + id + "-" + override + "-" + p + '"]',
                              )
                              ?.textContent?.split(p + ":")
                              .at(-1)
                              ?.split(" !important")[0] ?? "")
                          : el.style.getPropertyValue(p)
                      }
                      live={showLiveStyle}
                      commit={style}
                    />
                  </>
                )}
                <h3>Library & checkpoints</h3>
                <input placeholder="Name…" value={name} onChange={(e) => rename(e.target.value)} />
                <button onClick={checkpoint}>Save checkpoint</button>
                <button disabled={!el} onClick={saveComponent}>
                  Save component
                </button>
                {copied && (
                  <button disabled={!el} onClick={() => insert(copied)}>
                    Paste after selection
                  </button>
                )}
                {library.map((item) => (
                  <div key={item.id} className="studio-component">
                    <button disabled={!el} onClick={() => insert(item.html)}>
                      Insert {item.name}
                    </button>
                    <button
                      aria-label={"Delete component " + item.name}
                      title="Delete from the library"
                      onClick={() =>
                        void run("Deleting component…", async () =>
                          store((await api.deleteStudioComponent(item.id)).components),
                        )
                      }
                    >
                      ×
                    </button>
                  </div>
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
