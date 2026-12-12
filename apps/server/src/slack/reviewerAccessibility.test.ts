import { describe, expect, it, vi } from "vitest";
import { PNG } from "pngjs";
import {
  parseSlackReviewAccessibility,
  parseSlackReviewer,
  type GitForgeAccount,
  type SlackAxeViolation,
} from "@locus/shared";
import { loadAxeSource, runAxeOnPage, type A11yPage } from "./reviewerAccessibility.js";
import { startVisualCheck, type VisualBrowser } from "./reviewerVisual.js";

function png(): Buffer {
  const image = new PNG({ width: 4, height: 4 });
  image.data.fill(255);
  return PNG.sync.write(image);
}

const violation = (id: string, target: string, impact = "serious"): SlackAxeViolation => ({
  id,
  impact,
  help: `${id} help`,
  helpUrl: `https://dequeuniversity.com/rules/axe/4.14/${id}`,
  tags: ["wcag2aa", "wcag143"],
  nodes: [{ target: [target], html: "<div>", failureSummary: "Fix any of the following:\n  Do X" }],
});

/** A fake page: a string evaluate is the injected axe source, a function is the axe run. */
function fakePage(violations: SlackAxeViolation[] | Error) {
  const calls: unknown[] = [];
  const page: A11yPage = {
    async evaluate<R, A>(fn: string | ((arg: A) => R | Promise<R>), arg?: A): Promise<R> {
      calls.push(typeof fn === "string" ? "source" : arg);
      if (typeof fn === "string") return undefined as R;
      if (violations instanceof Error) throw violations;
      return violations as R;
    },
  };
  return { page, calls };
}

describe("runAxeOnPage", () => {
  it("injects axe and passes the disabled rules", async () => {
    const { page, calls } = fakePage([violation("label", "#email")]);
    const out = await runAxeOnPage(page, { disable: ["region"], source: "/* axe */" });
    expect(out.map((row) => row.id)).toEqual(["label"]);
    expect(calls[0]).toBe("source");
    expect(calls[1]).toMatchObject({ disable: ["region"] });
  });

  it("times out on a page that never answers", async () => {
    const page: A11yPage = { evaluate: () => new Promise(() => undefined) };
    await expect(runAxeOnPage(page, { disable: [], source: "x", timeoutMs: 10 })).rejects.toThrow(
      "axe timed out",
    );
  });

  it("loads the axe-core bundle", async () => {
    const source = await loadAxeSource();
    expect(source.length).toBeGreaterThan(100_000);
    expect(source).toContain("axe");
  });
});

describe("startVisualCheck with accessibility", () => {
  const github: GitForgeAccount = {
    id: "gh",
    kind: "github",
    name: "GitHub",
    token: "t",
    apiBaseUrl: "https://api.github.com",
  };
  const pr = {
    host: "github.com",
    owner: "acme",
    repo: "web",
    number: 7,
    repoUrl: "https://github.com/acme/web.git",
  };
  const pull = { headSha: "abc123", headRef: "feat", files: [{ path: "src/pages/Settings.tsx" }] };

  function browserWith(byHost: Record<string, SlackAxeViolation[] | Error>) {
    const browser: VisualBrowser = {
      async shoot(url, _width, onPage) {
        const host = new URL(url).host;
        if (onPage) await onPage(fakePage(byHost[host] ?? []).page);
        return png();
      },
      close: vi.fn(async () => undefined),
    };
    return async () => browser;
  }

  const reviewer = (accessibility: unknown, baseUrl = "https://staging.acme.dev") =>
    parseSlackReviewer({
      id: "r",
      channelId: "C1",
      visualCheck: {
        enabled: true,
        previewUrl: "https://pr-{number}.acme.dev",
        baseUrl,
        routes: { "src/pages/**": ["/settings"] },
        widths: [1280],
        inspect: false,
        accessibility,
      },
    })!;

  it("reports only the violations the base hasn't got", async () => {
    const notes: string[] = [];
    const capture = await startVisualCheck(
      {
        slack: {},
        visualBrowser: browserWith({
          "pr-7.acme.dev": [violation("color-contrast", ".old"), violation("label", "#email")],
          "staging.acme.dev": [violation("color-contrast", ".old")],
        }),
      } as never,
      {
        reviewer: reviewer({ enabled: true }),
        account: github,
        pr,
        pull,
        trace: { note: (text: string) => notes.push(text) } as never,
      },
    );
    expect(capture?.scans?.map((row) => row.side)).toEqual(["preview", "base"]);
    expect(capture?.a11y?.record).toMatchObject({ compared: true, issues: 1, existing: 1 });
    expect(capture?.a11y?.comments).toEqual([
      expect.objectContaining({
        path: "src/pages/Settings.tsx",
        source: "visual-check",
        body: expect.stringContaining("label help on `#email`. Fix: Do X"),
      }),
    ]);
    expect(notes.some((row) => row.includes("1 new issue at serious or above"))).toBe(true);
  });

  it("notes a page axe can't scan and goes on", async () => {
    const notes: string[] = [];
    const capture = await startVisualCheck(
      {
        slack: {},
        visualBrowser: browserWith({ "pr-7.acme.dev": new Error("boom") }),
      } as never,
      {
        reviewer: reviewer({ enabled: true }, ""),
        account: github,
        pr,
        pull,
        trace: { note: (text: string) => notes.push(text) } as never,
      },
    );
    expect(capture?.images).toHaveLength(1);
    expect(capture?.a11y?.record).toMatchObject({ pages: 0, failed: 1, issues: 0 });
    expect(notes.some((row) => row.includes("not scanned: boom"))).toBe(true);
  });

  it("doesn't scan when off", async () => {
    const capture = await startVisualCheck({ slack: {}, visualBrowser: browserWith({}) } as never, {
      reviewer: reviewer(parseSlackReviewAccessibility(undefined)),
      account: github,
      pr,
      pull,
    });
    expect(capture?.scans).toBeUndefined();
    expect(capture?.a11y).toBeUndefined();
  });
});
