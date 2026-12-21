import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ResponseTools, snippetLabel } from "./ChatActivity";
import { ConversationContext } from "./ConversationControls";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLDivElement | undefined;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = undefined;
});

function render(content: string) {
  const ctx = {
    open: vi.fn(),
    insert: vi.fn(),
    marks: [],
    model: "m",
    openPath: vi.fn(),
    preview: vi.fn(),
  };
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <ConversationContext.Provider value={ctx}>
        <ResponseTools messageId="m1" content={content} />
      </ConversationContext.Provider>,
    ),
  );
  return { el: host, ctx };
}

const longJs = "```js\nconst a = 1;\nconst b = 2;\nconst c = 3;\nexport { a, b, c };\n```";

describe("ResponseTools", () => {
  it("labels file and snippet chips so their purpose is clear", () => {
    const { el, ctx } = render(`Updated \`cart.test.js\`:\n\n${longJs}\n`);
    const group = el.querySelector(".chat-response-refs") as HTMLElement;
    expect(group.getAttribute("aria-label")).toBe("Files and snippets in this reply");
    const file = el.querySelector(".chat-response-file") as HTMLButtonElement;
    expect(file.textContent).toBe("cart.test.js");
    expect(file.title).toBe("Open cart.test.js in the editor");
    act(() => file.click());
    expect(ctx.openPath).toHaveBeenCalledWith("cart.test.js", undefined);
    const snippet = el.querySelector(".chat-response-snippet") as HTMLButtonElement;
    expect(snippet.textContent).toBe("Open JS snippet");
    expect(snippet.title).toBe("Open this code snippet in the Artefacts panel");
    act(() => snippet.click());
    expect(ctx.preview).toHaveBeenCalledWith("m1-0");
    expect(el.textContent).not.toContain("Open js · 1");
  });

  it("hides the snippet chip for trivial blocks but keeps previewable ones", () => {
    const { el, ctx } = render("```sh\nnpm test\n```\n\n```html\n<b>hi</b>\n```\n");
    const snippets = [...el.querySelectorAll(".chat-response-snippet")];
    expect(snippets.map((b) => b.textContent)).toEqual(["Open HTML snippet"]);
    act(() => (snippets[0] as HTMLButtonElement).click());
    // The preview id keeps the block's position in the reply.
    expect(ctx.preview).toHaveBeenCalledWith("m1-1");
  });

  it("renders nothing for a reply without files or snippets", () => {
    const { el } = render("Just prose.");
    expect(el.querySelector(".chat-response-refs")).toBeNull();
  });

  it("numbers snippets only when there is more than one", () => {
    expect(snippetLabel("ts", 0, 1)).toBe("Open TS snippet");
    expect(snippetLabel("ts", 1, 2)).toBe("Open TS snippet 2");
    expect(snippetLabel("", 0, 1)).toBe("Open code snippet");
  });
});
