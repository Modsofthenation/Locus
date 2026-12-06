import { describe, expect, it, vi } from "vitest";
import type { AgentSession, LinkedRepo, LocusConfig } from "@locus/shared";
import { ideSessionCreateInput, ideSessionFor, prIdeOpenDetail } from "./codebaseLaunch";

vi.mock("./lastAgent", async () => {
  const actual = await vi.importActual<typeof import("./lastAgent")>("./lastAgent");
  return {
    ...actual,
    loadLastAgent: () => ({ os: "ubuntu" as const, providerId: "grok", model: "grok-4" }),
  };
});

const repo: LinkedRepo = {
  id: "r1",
  name: "acme/app",
  checkout: { forge: "github", url: "https://github.com/acme/app.git", ref: "main" },
  openPullCount: 0,
  lastFetchAt: "2020-01-01T00:00:00.000Z",
  createdAt: "2020-01-01T00:00:00.000Z",
  updatedAt: "2020-01-01T00:00:00.000Z",
};

const config = {
  providers: [
    {
      id: "grok",
      name: "Grok",
      kind: "xai",
      baseUrl: "https://api.x.ai/v1",
      models: ["grok-4"],
      defaultModel: "grok-4",
      enabled: true,
      extraHeaders: {},
    },
  ],
  templates: [{ id: "host", os: "ubuntu", name: "Host" }],
} as unknown as LocusConfig;

describe("ideSessionCreateInput", () => {
  it("builds a host IDE session and does not persist last-agent prefs", () => {
    const input = ideSessionCreateInput(repo, config);
    expect(input).toMatchObject({
      title: "app",
      kind: "ide",
      runtime: "host",
      os: "ubuntu",
      startVm: false,
      repoId: "r1",
      providerId: "grok",
      model: "grok-4",
    });
  });
});

describe("ideSessionFor", () => {
  it("returns the unarchived IDE session for that repo", () => {
    const sessions = [
      { id: "other", kind: "agent", repoId: "r1", archived: false },
      { id: "old", kind: "ide", repoId: "r1", archived: true },
      { id: "hit", kind: "ide", repoId: "r1", archived: false },
    ] as AgentSession[];
    expect(ideSessionFor(sessions, "r1")?.id).toBe("hit");
    expect(ideSessionFor(sessions, undefined)).toBeUndefined();
  });
});

describe("prIdeOpenDetail", () => {
  it("focuses the first hunk when the operator did not pick a line", () => {
    expect(
      prIdeOpenDetail({
        sessionId: "s1",
        pull: {
          files: [{ path: "src/app.ts", patch: "@@ -1,2 +10,2 @@\n keep\n-old\n+new" }],
        },
        pullFiles: [{ path: "src/app.ts", hunks: [{ newStart: 99 }] }],
        comments: [{ path: "src/app.ts", line: 12, body: "nit", side: "RIGHT" }],
      }),
    ).toEqual({
      sessionId: "s1",
      files: ["src/app.ts"],
      comments: [{ path: "src/app.ts", line: 12, body: "nit", side: "RIGHT" }],
      focus: { path: "src/app.ts", line: 10 },
    });
  });
});
