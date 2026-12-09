import { describe, expect, it, vi } from "vitest";
import { PNG } from "pngjs";
import {
  parseSlackReviewer,
  type AiProvider,
  type GitForgeAccount,
  type LocusConfig,
} from "@locus/shared";
import type { ChatEvent, CompleteRequest } from "@locus/providers";
import {
  captureVisualShots,
  composeVisualPair,
  findVisualPreviewUrl,
  inspectVisualShots,
  startVisualCheck,
  type VisualBrowser,
} from "./reviewerVisual.js";

function png(width: number, height: number): Buffer {
  const image = new PNG({ width, height });
  image.data.fill(255);
  return PNG.sync.write(image);
}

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

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function reviewer(visualCheck: unknown) {
  return parseSlackReviewer({ id: "r", channelId: "C1", visualCheck })!;
}

function fakeBrowser(opts: { fail?: (url: string) => boolean } = {}) {
  const shots: Array<{ url: string; width: number }> = [];
  const browser: VisualBrowser = {
    async shoot(url, width) {
      shots.push({ url, width });
      if (opts.fail?.(url)) throw new Error("HTTP 500");
      return png(Math.round(width / 100), 9);
    },
    close: vi.fn(async () => undefined),
  };
  return { browser, shots, launch: async () => browser };
}

describe("composeVisualPair", () => {
  it("puts before and after side by side with a gap", () => {
    const out = PNG.sync.read(composeVisualPair(png(10, 4), png(6, 8)));
    expect(out.width).toBe(6 + 8 + 10);
    expect(out.height).toBe(8);
    const alone = png(5, 5);
    expect(composeVisualPair(alone)).toBe(alone);
  });
});

describe("findVisualPreviewUrl", () => {
  it("fills a template without calling the forge", async () => {
    const fetchFn = vi.fn();
    const found = await findVisualPreviewUrl({
      check: reviewer({ previewUrl: "https://pr-{number}.acme.dev" }).visualCheck,
      account: github,
      pr,
      fetch: fetchFn as unknown as typeof fetch,
    });
    expect(found.url).toBe("https://pr-7.acme.dev");
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("reads GitHub deployments of the head", async () => {
    const fetchFn = vi.fn(async (url: string) => {
      if (url.includes("/deployments?sha=abc123"))
        return json([{ id: 11, sha: "abc123", environment: "Preview" }]);
      if (url.includes("/deployments/11/statuses"))
        return json([{ state: "success", environment_url: "https://web-git-x.vercel.app" }]);
      return json({}, 404);
    });
    const found = await findVisualPreviewUrl({
      check: reviewer(true).visualCheck,
      account: github,
      pr,
      headSha: "abc123",
      fetch: fetchFn as unknown as typeof fetch,
    });
    expect(found).toEqual({ url: "https://web-git-x.vercel.app" });
    expect(fetchFn.mock.calls[0]?.[0]).toBe(
      "https://api.github.com/repos/acme/web/deployments?sha=abc123&per_page=10",
    );
  });

  it("reads GitLab deployments and says why when there is none", async () => {
    const gitlab: GitForgeAccount = { ...github, kind: "gitlab", apiBaseUrl: "https://gl/api/v4" };
    const fetchFn = vi.fn(async () =>
      json([
        {
          id: 1,
          sha: "abc123",
          status: "success",
          environment: { name: "review/feat", external_url: "https://feat.review.acme.dev" },
        },
      ]),
    );
    const found = await findVisualPreviewUrl({
      check: reviewer(true).visualCheck,
      account: gitlab,
      pr,
      headSha: "abc123",
      fetch: fetchFn as unknown as typeof fetch,
    });
    expect(found.url).toBe("https://feat.review.acme.dev");
    const none = await findVisualPreviewUrl({
      check: reviewer(true).visualCheck,
      account: github,
      pr,
      headSha: "abc123",
      fetch: (async () => json([])) as unknown as typeof fetch,
    });
    expect(none).toEqual({ why: "no preview deployment found" });
    const failed = await findVisualPreviewUrl({
      check: reviewer(true).visualCheck,
      account: github,
      pr,
      headSha: "abc123",
      fetch: (async () => json({}, 403)) as unknown as typeof fetch,
    });
    expect(failed.why).toContain("HTTP 403");
  });
});

describe("captureVisualShots", () => {
  it("shoots preview and base at each width and composes them", async () => {
    const { shots, launch, browser } = fakeBrowser();
    const capture = await captureVisualShots({
      previewUrl: "https://pr-7.acme.dev",
      baseUrl: "https://acme.dev",
      routes: [{ path: "/settings", files: ["src/Settings.tsx"] }],
      widths: [1280, 390],
      launch,
    });
    expect(shots.map((row) => `${row.url}@${row.width}`)).toEqual([
      "https://pr-7.acme.dev/settings@1280",
      "https://acme.dev/settings@1280",
      "https://pr-7.acme.dev/settings@390",
      "https://acme.dev/settings@390",
    ]);
    expect(capture.images).toHaveLength(2);
    expect(capture.images[0]?.meta).toEqual({
      route: "/settings",
      width: 1280,
      compare: true,
      files: ["src/Settings.tsx"],
    });
    expect(capture.record.shots.every((row) => row.preview && row.base)).toBe(true);
    expect(browser.close).toHaveBeenCalled();
  });

  it("records failures, stops at the time budget and survives no browser", async () => {
    const { launch } = fakeBrowser({ fail: (url) => url.endsWith("/broken") });
    let t = 0;
    const capture = await captureVisualShots({
      previewUrl: "https://pr-7.acme.dev",
      routes: [
        { path: "/broken", files: ["a.tsx"] },
        { path: "/", files: ["b.tsx"] },
        { path: "/late", files: ["c.tsx"] },
      ],
      widths: [1280],
      launch,
      now: () => (t += 40),
      budgetMs: 100,
    });
    expect(capture.record.shots.map((row) => row.error ?? "ok")).toEqual([
      "HTTP 500",
      "ok",
      "out of time",
    ]);
    expect(capture.images).toHaveLength(1);
    const none = await captureVisualShots({
      previewUrl: "https://pr-7.acme.dev",
      routes: [{ path: "/", files: ["a.tsx"] }],
      widths: [1280],
      launch: async () => {
        throw new Error("no chrome");
      },
    });
    expect(none.record.skipped).toContain("no browser");
  });
});

describe("startVisualCheck", () => {
  const pull = {
    headSha: "abc123",
    headRef: "feat",
    files: [{ path: "src/pages/Settings.tsx" }, { path: "README.md" }],
  };

  it("does nothing when off or when no UI file changed", async () => {
    const slack = { upload: vi.fn() };
    expect(
      await startVisualCheck({ slack } as never, {
        reviewer: reviewer(false),
        account: github,
        pr,
        pull,
      }),
    ).toBeUndefined();
    expect(
      await startVisualCheck({ slack } as never, {
        reviewer: reviewer(true),
        account: github,
        pr,
        pull: { ...pull, files: [{ path: "src/api.ts" }] },
      }),
    ).toBeUndefined();
  });

  it("posts the screenshots in the thread", async () => {
    const upload = vi.fn(async () => ({}));
    const { launch } = fakeBrowser();
    const capture = await startVisualCheck({ slack: { upload }, visualBrowser: launch } as never, {
      reviewer: reviewer({
        enabled: true,
        previewUrl: "https://pr-{number}.acme.dev",
        routes: { "src/pages/**": ["/settings"] },
        widths: [1280],
      }),
      account: github,
      pr,
      pull,
      post: { channelId: "C1", threadTs: "111.1" },
    });
    expect(capture?.record.posted).toBe(1);
    expect(upload).toHaveBeenCalledWith(
      "C1",
      expect.objectContaining({
        filename: "visual-settings-1280.png",
        mime: "image/png",
        threadTs: "111.1",
        comment: expect.stringContaining("Visual check of https://pr-7.acme.dev"),
      }),
    );
  });

  it("skips with a reason when there is no preview", async () => {
    const capture = await startVisualCheck(
      { slack: {}, fetch: (async () => json([])) as unknown as typeof fetch } as never,
      { reviewer: reviewer(true), account: github, pr, pull },
    );
    expect(capture?.record.skipped).toBe("no preview deployment found");
  });
});

describe("inspectVisualShots", () => {
  const provider = { id: "p", name: "P", kind: "anthropic" } as unknown as AiProvider;
  const capture = {
    record: { shots: [], posted: 0, findings: 0 },
    images: [
      {
        png: png(4, 4),
        meta: { route: "/", width: 390, compare: false, files: ["src/App.css"] },
      },
    ],
  };

  it("sends the images and turns the reply into findings", async () => {
    const requests: CompleteRequest[] = [];
    const complete = async function* (req: CompleteRequest): AsyncIterable<ChatEvent> {
      requests.push(req);
      yield {
        type: "text",
        text: '{"findings":[{"image":1,"severity":"major","body":"Menu covers the title"}]}',
      };
      yield { type: "usage", inputTokens: 1200, outputTokens: 40 };
    };
    const out = await inspectVisualShots(
      { complete },
      {
        reviewer: reviewer(true),
        config: {} as LocusConfig,
        pick: { provider, model: "m", cli: false },
        capture,
        pull: { owner: "acme", repo: "web", number: 7 },
      },
    );
    expect(requests[0]?.messages[0]?.images?.[0]?.mime).toBe("image/png");
    expect(out.comments).toEqual([
      expect.objectContaining({
        path: "src/App.css",
        severity: "major",
        source: "visual-check",
      }),
    ]);
    expect(out.usage.inputTokens).toBe(1200);
  });

  it("skips a CLI agent and inspect off", async () => {
    const complete = vi.fn();
    const cli = await inspectVisualShots(
      { complete: complete as never },
      {
        reviewer: reviewer(true),
        config: {} as LocusConfig,
        pick: { provider, model: "m", cli: true },
        capture,
        pull: { owner: "acme", repo: "web", number: 7 },
      },
    );
    expect(cli.note).toBe("not inspected: CLI agent");
    const off = await inspectVisualShots(
      { complete: complete as never },
      {
        reviewer: reviewer({ enabled: true, inspect: false }),
        config: {} as LocusConfig,
        pick: { provider, model: "m", cli: false },
        capture,
        pull: { owner: "acme", repo: "web", number: 7 },
      },
    );
    expect(off.comments).toEqual([]);
    expect(complete).not.toHaveBeenCalled();
  });
});
