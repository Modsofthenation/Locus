import { describe, it, expect } from "vitest";
import {
  apply,
  changedLocks,
  find,
  fixViewportHeight,
  identify,
  key,
  layers,
  preview,
  proposals,
  read,
  setStyle,
  write,
} from "./studioModel";
import { removeBoard } from "./studioWorkspace";
import { referenceDesign } from "./studioAI";

function fixture() {
  return read(
    identify(
      read(
        '<!doctype html><html lang="en"><head><style>p{color:black}</style></head><body><section><p>One</p></section><p>Two</p><script>window.active=true</script></body></html>',
      ),
    ),
  );
}
describe("Studio documents", () => {
  it("leaves executable content in the source only and keeps layer identity on edits", () => {
    const doc = fixture();
    expect(doc.documentElement.lang).toBe("en");
    const first = find(doc, "l2")!;
    first.insertAdjacentHTML("afterend", first.outerHTML);
    const next = identify(doc);
    expect(layers(read(next)).map((el) => el.getAttribute(key))).toEqual(["l1", "l2", "l4", "l3"]);
    expect(next).toContain("window.active");
    const frame = preview(next, "dark", "Long text");
    expect(frame).not.toContain("window.active");
    expect(frame).toContain("OneOneOneOne");
    expect(frame).toContain("default-src 'none'");
    expect(next).not.toContain("OneOne");
  });
  it("enforces scope on every proposed element and treats replacements as plain text", () => {
    const doc = fixture();
    const changes = proposals(
      doc,
      ["l1"],
      JSON.stringify([
        { id: "l2", text: "<img>", reason: "Copy" },
        { id: "l3", reason: "Out", text: "lost" },
      ]),
    );
    expect(changes[1].blocked).toBe("Outside selection");
    const result = apply(doc, changes);
    expect(result).toContain("&lt;img&gt;");
    expect(result).toContain("Two");
  });
  it.each(["content", "layout", "styling", "everything"])(
    "respects %s locks through ancestors",
    (lock) => {
      const doc = fixture();
      find(doc, "l1")!.dataset.locusLock = lock;
      const changes = proposals(
        doc,
        [],
        JSON.stringify([
          { id: "l2", reason: "Copy", text: "new" },
          { id: "l2", reason: "Size", styles: { width: "40px" } },
          { id: "l2", reason: "Style", styles: { color: "red" } },
        ]),
      );
      expect(changes.filter((c) => c.blocked).map((c) => c.reason)).toEqual(
        lock === "everything"
          ? ["Copy", "Size", "Style"]
          : [lock === "layout" ? "Size" : lock === "content" ? "Copy" : "Style"],
      );
    },
  );
  it("rejects CSS injection and disallows generated executable markup", () => {
    const doc = fixture();
    expect(() => setStyle(find(doc, "l2")!, "width", "1px}</style>", 390)).toThrow();
    expect(() => referenceDesign('{"tag":"script"}')).toThrow();
    expect(referenceDesign('{"tag":"p","text":"<script>"}')).toContain("&lt;script&gt;");
  });
  it("replaces and clears a single breakpoint without touching other widths", () => {
    const doc = fixture(),
      node = find(doc, "l2")!;
    setStyle(node, "color", "red", 390);
    setStyle(node, "color", "blue", 390);
    setStyle(node, "color", "green", 768);
    expect(write(doc)).not.toContain("red");
    expect(write(doc)).toContain("max-width:599px");
    setStyle(node, "color", "", 390);
    expect(write(doc)).not.toContain("blue");
    expect(write(doc)).toContain("green");
  });
});

it("keeps section regeneration inside its target and refuses to overwrite nested locks", () => {
  const doc = fixture(),
    node = find(doc, "l2")!;
  node.dataset.locusLock = "content";
  const replacement = read(
    referenceDesign(
      JSON.stringify({ tag: "section", children: [{ tag: "h1", text: "New title" }] }),
    ),
  ).body.firstElementChild as HTMLElement;
  const change = { id: "l1", reason: "Regenerate", replacement };
  expect(apply(doc, [change])).not.toContain("New title");
  delete node.dataset.locusLock;
  const updated = read(apply(doc, [change]));
  expect(find(updated, "l1")?.textContent).toBe("New title");
  expect(find(updated, "l3")?.textContent).toBe("Two");
  expect(layers(updated)).toHaveLength(3);
});

it("warns when an external edit removes a lock or changes a protected subtree", () => {
  const original =
    '<section data-locus-layer="l1" data-locus-lock="everything" aria-label="Hero"><p>Hello</p></section><footer>old</footer>';
  expect(changedLocks(original, original.replace("old", "new"))).toEqual([]);
  expect(changedLocks(original, original.replace("Hello", "Bye"))).toEqual(["Hero"]);
  expect(changedLocks(original, original.replace('data-locus-layer="l1"', ""))).toEqual(["Hero"]);
});

it("remaps prototype destinations when a board is removed", () => {
  const boards = ["a", "b", "c"].map((name) => ({
    name,
    width: 400,
    x: 0,
    y: 0,
    html: "",
    links: { l1: 1, l2: 2, l3: 0 },
  }));
  const remaining = removeBoard(boards, 1);
  expect(remaining.map((b) => b.name)).toEqual(["a", "c"]);
  expect(remaining[0].links).toEqual({ l2: 1, l3: 0 });
  expect(boards[0].links.l1).toBe(1);
});

it("applies a responsive change to its own screen size only", () => {
  const raw = JSON.stringify([
    { id: "l2", reason: "Phone", responsive: { phone: { "font-size": "14px" } } },
    { id: "l3", reason: "All", styles: { color: "red" } },
  ]);
  const changes = proposals(fixture(), [], raw, true);
  expect(changes.map((c) => c.blocked)).toEqual([undefined, "Would change every screen size"]);
  const next = read(apply(fixture(), changes));
  expect(find(next, "l2")!.style.fontSize).toBe("");
  expect(next.querySelector('[data-locus-rule="l2-390-font-size"]')?.textContent).toContain(
    "@media (max-width:599px)",
  );
  expect(proposals(fixture(), [], raw)[1].blocked).toBeUndefined();
  const locked = fixture();
  find(locked, "l2")!.dataset.locusLock = "styling";
  expect(proposals(locked, [], raw)[0].blocked).toMatch(/styling locked/);
});

it("lets a draft load only its own files", () => {
  const html =
    '<head><link rel="stylesheet" href="kit.css"><link rel="stylesheet" href="https://x.test/a.css"><link rel="stylesheet" href="//x.test/b.css"><link rel="preload" href="c.js"></head><body><img src="a.png"></body>';
  expect(preview(html, "auto", "Normal")).not.toContain("<link");
  const files = "http://127.0.0.1:7420/api/sessions/s1/canvas-files/";
  const doc = read(preview(html, "auto", "Normal", files));
  expect([...doc.querySelectorAll("link")].map((el) => el.getAttribute("href"))).toEqual([
    "kit.css",
  ]);
  const policy = doc.querySelector("meta")!.content;
  expect(policy).toContain("img-src data: https: " + files);
  expect(policy).toContain("default-src 'none'");
  expect(doc.head.firstElementChild?.localName).toBe("meta");
});

it("fixes vh to one window without touching selectors", () => {
  expect(fixViewportHeight(".h-100vh{height:100vh;margin:-50dvh 0;top:calc(100% - 10vh)}")).toBe(
    ".h-100vh{height:860px;margin:-430px 0;top:calc(100% - 86px)}",
  );
});
