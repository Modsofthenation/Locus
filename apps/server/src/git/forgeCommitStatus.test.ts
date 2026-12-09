import { describe, expect, it } from "vitest";
import type { GitForgeAccount } from "@locus/shared";
import { ForgeClient } from "./forge.js";

const account = (kind: GitForgeAccount["kind"], apiBaseUrl: string): GitForgeAccount => ({
  id: kind,
  kind,
  name: kind,
  token: "t",
  apiBaseUrl,
});

interface Call {
  method: string;
  url: string;
  body?: Record<string, unknown>;
}

function client(status = 201, text = "{}"): { forge: ForgeClient; calls: Call[] } {
  const calls: Call[] = [];
  const forge = new ForgeClient(async (input, init) => {
    calls.push({
      method: init?.method ?? "GET",
      url: String(input),
      ...(typeof init?.body === "string"
        ? { body: JSON.parse(init.body) as Record<string, unknown> }
        : {}),
    });
    return new Response(text, { status });
  });
  return { forge, calls };
}

const input = {
  sha: "abc123",
  state: "failure" as const,
  context: "locus/review",
  description: "2 major findings open",
  targetUrl: "https://slack.com/archives/C1/p1",
};

describe("setCommitStatus", () => {
  it("posts a GitHub status", async () => {
    const { forge, calls } = client();
    await forge.setCommitStatus(account("github", "https://api.github.com"), "acme", "api", input);
    expect(calls).toEqual([
      {
        method: "POST",
        url: "https://api.github.com/repos/acme/api/statuses/abc123",
        body: {
          state: "failure",
          context: "locus/review",
          description: "2 major findings open",
          target_url: "https://slack.com/archives/C1/p1",
        },
      },
    ]);
  });

  it("posts a Gitea status the same way", async () => {
    const { forge, calls } = client();
    await forge.setCommitStatus(account("gitea", "https://git.acme.dev/api/v1"), "acme", "api", {
      ...input,
      state: "pending",
    });
    expect(calls[0]).toMatchObject({
      url: "https://git.acme.dev/api/v1/repos/acme/api/statuses/abc123",
      body: { state: "pending" },
    });
  });

  it("maps GitLab states into the query and accepts an unchanged state", async () => {
    const { forge, calls } = client();
    await forge.setCommitStatus(
      account("gitlab", "https://gitlab.com/api/v4"),
      "acme",
      "api",
      input,
    );
    const url = new URL(calls[0]!.url);
    expect(url.pathname).toBe("/api/v4/projects/acme%2Fapi/statuses/abc123");
    expect(url.searchParams.get("state")).toBe("failed");
    expect(url.searchParams.get("name")).toBe("locus/review");
    const same = client(400, '{"message":"Cannot transition status via :run from :running"}');
    await expect(
      same.forge.setCommitStatus(account("gitlab", "https://gitlab.com/api/v4"), "acme", "api", {
        ...input,
        state: "pending",
      }),
    ).resolves.toBeUndefined();
  });

  it("posts a Bitbucket build status with a URL", async () => {
    const { forge, calls } = client();
    await forge.setCommitStatus(
      account("bitbucket", "https://api.bitbucket.org/2.0"),
      "acme",
      "api",
      {
        ...input,
        state: "success",
        targetUrl: undefined,
        fallbackUrl: "https://bitbucket.org/acme/api/pull-requests/4",
      },
    );
    expect(calls[0]).toMatchObject({
      url: "https://api.bitbucket.org/2.0/repositories/acme/api/commit/abc123/statuses/build",
      body: {
        key: "locus/review",
        state: "SUCCESSFUL",
        url: "https://bitbucket.org/acme/api/pull-requests/4",
      },
    });
  });

  it("throws on a refusal and on forges without statuses", async () => {
    const { forge } = client(403, '{"message":"Resource not accessible by integration"}');
    await expect(
      forge.setCommitStatus(account("github", "https://api.github.com"), "acme", "api", input),
    ).rejects.toThrow();
    const azure = account("azuredevops", "https://dev.azure.com/acme");
    await expect(forge.setCommitStatus(azure, "acme", "api", input)).rejects.toThrow(
      /not supported/,
    );
  });
});
