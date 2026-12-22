import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { find, key, preview } from "./studioModel";

export interface FrameProps {
  html: string;
  width: number;
  theme: string;
  stress: string;
  scale: number;
  selected: string[];
  highlights: string[];
  focus: number;
  select: (id: string, add: boolean) => void;
  edit: (id: string) => void;
  move: (id: string, mode: string, dx: number, dy: number, live: Document) => void;
  drop: (id: string, file: File) => void;
  sync: (frame: HTMLIFrameElement) => void;
  action: (e: KeyboardEvent) => void;
  toolbar?: ReactNode;
  resize?: (width: number) => void;
  linked?: (id: string) => void;
}
export function StudioFrame(props: FrameProps) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [box, setBox] = useState<DOMRect>();
  const [measurement, setMeasurement] = useState("");
  const [drag, setDrag] = useState<{ x: number; y: number; mode: string }>();
  const [epoch, loaded] = useState(0);
  const scroll = useRef(0);
  const current = useRef(props);
  useEffect(() => {
    current.current = props;
  });
  const active = props.selected.at(-1);
  const { html, theme, stress } = props;
  const src = useMemo(() => preview(html, theme, stress), [html, theme, stress]);
  useEffect(() => {
    const frame = ref.current;
    const doc = frame?.contentDocument;
    const win = frame?.contentWindow;
    if (!frame || !doc || !win || !epoch) return;
    win.scrollTo(0, scroll.current);
    function target(e: Event) {
      return (e.target as Element)?.closest?.("[" + key + "]")?.getAttribute(key);
    }
    const click = (e: MouseEvent) => {
      e.preventDefault();
      const id = target(e);
      if (id) {
        if (current.current.linked) current.current.linked(id);
        else current.current.select(id, e.shiftKey);
      }
    };
    const dbl = (e: MouseEvent) => {
      const id = target(e);
      if (id) current.current.edit(id);
    };
    const move = (e: MouseEvent) => {
      const id = target(e);
      const first = find(doc, current.current.selected.at(-1) ?? "");
      const other = id && find(doc, id);
      if (!e.altKey || !first || !other) {
        setMeasurement("");
        return;
      }
      const a = first.getBoundingClientRect(),
        b = other.getBoundingClientRect();
      setMeasurement(
        Math.round(Math.max(0, a.left - b.right, b.left - a.right)) +
          "px ↔  " +
          Math.round(Math.max(0, a.top - b.bottom, b.top - a.bottom)) +
          "px ↕",
      );
    };
    const scrolled = () => {
      scroll.current = win.scrollY;
      current.current.sync(frame);
    };
    const keys = (e: KeyboardEvent) => current.current.action(e);
    const prevent = (e: Event) => e.preventDefault();
    doc.addEventListener("click", click);
    doc.addEventListener("contextmenu", click);
    doc.addEventListener("dblclick", dbl);
    doc.addEventListener("mousemove", move);
    doc.addEventListener("keydown", keys);
    doc.addEventListener("keyup", keys);
    doc.addEventListener("dragover", prevent);
    doc.addEventListener("drop", (e) => {
      e.preventDefault();
      const file = e.dataTransfer?.files[0],
        id = target(e);
      if (file && id) current.current.drop(id, file);
    });
    win.addEventListener("scroll", scrolled);
    return () => win.removeEventListener("scroll", scrolled);
  }, [epoch]);
  useEffect(() => {
    const doc = ref.current?.contentDocument;
    const win = ref.current?.contentWindow;
    if (!doc?.documentElement || !doc.body || !win || !epoch) return;
    const el = active ? find(doc, active) : null;
    const measure = () => setBox(el?.getBoundingClientRect());
    let raf = 0;
    const observer = new doc.defaultView!.ResizeObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(measure);
    });
    if (el) observer.observe(el);
    observer.observe(doc.documentElement);
    win.addEventListener("scroll", measure);
    measure();
    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      win.removeEventListener("scroll", measure);
    };
  }, [active, props.width, epoch]);
  useEffect(() => {
    const doc = ref.current?.contentDocument;
    if (!doc?.head || !doc.body || !epoch) return;
    const marked = new Set([...props.highlights, ...props.selected]);
    const style = doc.createElement("style");
    style.textContent = Array.from(marked)
      .filter((id) => /^l\d+$/.test(id))
      .map(
        (id) =>
          "[" +
          key +
          "=" +
          id +
          "]{outline:2px solid " +
          (props.selected.includes(id) ? "#7061ff" : "#e19b18") +
          " !important}",
      )
      .join("\n");
    doc.head.append(style);
    return () => style.remove();
  }, [epoch, props.highlights, props.selected]);
  useEffect(() => {
    const doc = ref.current?.contentDocument;
    if (!doc?.body || !epoch) return;
    const clipped: HTMLElement[] = [];
    const style = doc.createElement("style");
    for (const node of doc.body.querySelectorAll<HTMLElement>("[" + key + "]")) {
      if (node.clientWidth && node.scrollWidth > node.clientWidth + 2 && winClips(node))
        clipped.push(node);
    }
    style.textContent = clipped
      .map((el) => "[" + key + "=" + el.getAttribute(key) + "]{outline:2px dashed #dc5246}")
      .join("\n");
    doc.head.append(style);
    return () => style.remove();
  }, [epoch, props.width]);
  useEffect(() => {
    const doc = ref.current?.contentDocument;
    if (doc?.body && active && props.focus) find(doc, active)?.scrollIntoView({ block: "nearest" });
  }, [props.focus, active]);
  function handle(mode: string) {
    return (
      <button
        className={"studio-handle " + mode}
        title={"Drag " + mode}
        aria-label={"Drag " + mode}
        onPointerDown={(e) => {
          const startX = e.clientX,
            startY = e.clientY;
          const node = e.currentTarget;
          node.setPointerCapture(e.pointerId);
          let x = 0,
            y = 0;
          const doc = ref.current?.contentDocument;
          const selected = doc && active && find(doc, active);
          const siblings = selected
            ? Array.from(selected.parentElement?.children ?? [])
                .filter((item) => item !== selected)
                .map((item) => item.getBoundingClientRect())
            : [];
          node.onpointermove = (ev) => {
            const step = ev.altKey ? 1 : 4;
            x = Math.round((ev.clientX - startX) / props.scale / step) * step;
            y = Math.round((ev.clientY - startY) / props.scale / step) * step;
            if (mode === "move" && box && !ev.altKey) {
              for (const sibling of siblings) {
                if (Math.abs(sibling.left - box.left - x) < 5) x = sibling.left - box.left;
                if (Math.abs(sibling.top - box.top - y) < 5) y = sibling.top - box.top;
              }
            }
            setDrag({ x, y, mode });
          };
          node.onlostpointercapture = () => {
            node.onpointermove = null;
            setDrag(undefined);
            if (mode === "viewport") props.resize?.(Math.max(280, Math.min(2400, props.width + x)));
            else if (active && (x || y))
              props.move(active, mode, x, y, ref.current!.contentDocument!);
          };
        }}
      >
        {mode === "viewport"
          ? "↔"
          : mode === "move"
            ? "✥"
            : mode === "resize"
              ? "◢"
              : mode === "padding"
                ? "P"
                : "M"}
      </button>
    );
  }
  return (
    <div className="studio-frame" style={{ width: props.width, height: 860 }}>
      <iframe
        title={"Studio preview " + props.width}
        sandbox="allow-same-origin"
        srcDoc={src}
        ref={ref}
        onLoad={() => loaded((n) => n + 1)}
      />
      {box && active && props.toolbar && (
        <div
          className="studio-bounds"
          style={{ left: box.x, top: box.y, width: box.width, height: box.height }}
        >
          {["move", "padding", "margin", "resize"].map((mode) => (
            <span key={mode}>{handle(mode)}</span>
          ))}
          {drag && (
            <div
              className="studio-guide"
              style={{ transform: "translate(" + drag.x + "px," + drag.y + "px)" }}
            >
              {drag.x} × {drag.y}px
            </div>
          )}
        </div>
      )}
      {box && props.toolbar && (
        <div
          className="studio-float"
          style={{
            left: Math.max(0, Math.min(box.x, props.width - 425)),
            top: Math.max(0, Math.min(805, box.y < 52 ? box.bottom + 6 : box.y - 50)),
          }}
        >
          {props.toolbar}
        </div>
      )}
      {props.resize && handle("viewport")}
      {(measurement || drag?.mode === "viewport") && (
        <output>{measurement || props.width + (drag?.x ?? 0) + "px"}</output>
      )}
    </div>
  );
}
function winClips(node: HTMLElement) {
  const overflow = node.ownerDocument.defaultView?.getComputedStyle(node).overflowX;
  return overflow !== "auto" && overflow !== "scroll";
}
