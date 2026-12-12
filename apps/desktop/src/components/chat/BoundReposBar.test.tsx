import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentSession } from "@locus/shared";
import { BoundReposBar } from "./BoundReposBar";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const base = {
  id: "s",
  title: "Chat",
  os: "ubuntu",
  templateId: "ubuntu-24.04",
  providerId: "p",
  model: "m",
  status: "idle",
  messages: [],
  createdAt: "2020-01-01T00:00:00.000Z",
  updatedAt: "2020-01-01T00:00:00.000Z",
} as unknown as AgentSession;

let root: Root | undefined;
let host: HTMLDivElement | undefined;

function render(session: AgentSession) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(<BoundReposBar session={session} />));
  return host;
}

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = undefined;
});

describe("BoundReposBar", () => {
  it("renders nothing without a repo", () => {
    expect(render(base).querySelector("[data-testid=bound-repos]")).toBeNull();
  });

  it("lists the session's repo first, then extras", () => {
    const el = render({
      ...base,
      gitBranch: "feature/x",
      repo: { forge: "github", url: "https://github.com/acme/app.git" },
      extraRepos: [
        { forge: "github", url: "https://github.com/acme/lib.git", dest: "/workspace/lib" },
      ],
    });
    const rows = [...el.querySelectorAll(".bound-repo")];
    expect(rows.map((row) => row.querySelector(".bound-repo-name")?.textContent)).toEqual([
      "acme/app",
      "acme/lib",
    ]);
    expect(rows[0]?.getAttribute("data-primary")).toBe("true");
    expect(rows[0]?.textContent).toContain("feature/x");
    expect(rows[0]?.textContent).toContain("primary");
    expect(rows[1]?.getAttribute("title")).toContain("/workspace/lib");
    expect(el.querySelector(".bound-repos-label")?.textContent).toBe("Repos");
  });
});
