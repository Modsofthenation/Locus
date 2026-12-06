import { describe, expect, it } from "vitest";
import type { GitForgeAccount } from "@locus/shared";
import { ForgeClient } from "./forge.js";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const gh: GitForgeAccount = {
  id: "gh",
  kind: "github",
  name: "GitHub",
  token: "t",
  apiBaseUrl: "https://api.github.com",
};
const gl: GitForgeAccount = {
  id: "gl",
  kind: "gitlab",
  name: "GitLab",
  token: "t",
  apiBaseUrl: "https://gitlab.com/api/v4",
};

interface Call {
  method: string;
  url: string;
  body?: Record<string, unknown>;
  /** A body that isn't JSON (Bitbucket's form post). */
  raw?: string;
}

function parseBody(body: string): Pick<Call, "body" | "raw"> {
  try {
    return { body: JSON.parse(body) as Record<string, unknown> };
  } catch {
    return { raw: body };
  }
}

function client(handler: (call: Call) => Response): { forge: ForgeClient; calls: Call[] } {
  const calls: Call[] = [];
  const forge = new ForgeClient(async (input, init) => {
    const call: Call = {
      method: init?.method ?? "GET",
      url: String(input),
      ...(typeof init?.body === "string" ? parseBody(init.body) : {}),
    };
    calls.push(call);
    return handler(call);
  });
  return { forge, calls };
}

const input = {
  branch: "locus/review-conventions-2026-11-22",
  base: "main",
  path: "REVIEW.md",
  content: "# Review\n",
  message: "Add review conventions learned from dismissals",
};

describe("commitFileToNewBranch", () => {
  it("GitHub: cuts the branch from base and replaces an existing file by its blob sha", async () => {
    const { forge, calls } = client((call) => {
      if (call.url.endsWith("/git/ref/heads/main")) return json({ object: { sha: "base123" } });
      if (call.url.includes("/contents/REVIEW.md?ref=base123")) {
        return json({ type: "file", sha: "blob9" });
      }
      if (call.url.endsWith("/git/refs")) return json({ ref: "x" }, 201);
      if (call.method === "PUT") return json({ content: {} }, 200);
      return json({}, 404);
    });
    await forge.commitFileToNewBranch(gh, "acme", "api", input);
    const ref = calls.find((row) => row.url.endsWith("/git/refs"))!;
    expect(ref.body).toEqual({ ref: `refs/heads/${input.branch}`, sha: "base123" });
    const put = calls.find((row) => row.method === "PUT")!;
    expect(put.url).toBe("https://api.github.com/repos/acme/api/contents/REVIEW.md");
    expect(put.body).toMatchObject({ branch: input.branch, sha: "blob9", message: input.message });
    expect(Buffer.from(String(put.body!.content), "base64").toString("utf8")).toBe("# Review\n");

    // The caller couldn't read a file that exists: stop before creating the branch.
    calls.length = 0;
    await expect(
      forge.commitFileToNewBranch(gh, "acme", "api", { ...input, expectNew: true }),
    ).rejects.toThrow("exists on main");
    expect(calls.some((row) => row.url.endsWith("/git/refs"))).toBe(false);
  });

  it("GitLab: one commit that starts the branch from base, create or update", async () => {
    let exists = false;
    const { forge, calls } = client((call) => {
      if (call.method === "HEAD") return new Response(null, { status: exists ? 200 : 404 });
      if (call.url.endsWith("/repository/commits")) return json({ id: "c1" }, 201);
      return json({}, 404);
    });
    await forge.commitFileToNewBranch(gl, "group/sub", "svc", input);
    const commit = calls.find((row) => row.url.endsWith("/repository/commits"))!;
    expect(commit.url).toBe(
      "https://gitlab.com/api/v4/projects/group%2Fsub%2Fsvc/repository/commits",
    );
    expect(commit.body).toMatchObject({
      branch: input.branch,
      start_branch: "main",
      actions: [{ action: "create", file_path: "REVIEW.md", content: "# Review\n" }],
    });
    exists = true;
    await forge.commitFileToNewBranch(gl, "group/sub", "svc", input);
    expect(calls.at(-1)!.body).toMatchObject({ actions: [{ action: "update" }] });
  });

  it("Gitea / Forgejo: the contents API cuts the branch and writes the file in one call", async () => {
    const existing: { blob?: string } = {};
    const { forge, calls } = client((call) => {
      if (call.method === "GET" && call.url.includes("/contents/REVIEW.md?ref=main")) {
        return existing.blob
          ? json({ type: "file", sha: existing.blob })
          : json({ message: "not found" }, 404);
      }
      if (call.url.endsWith("/contents/REVIEW.md")) return json({ content: {} }, 201);
      return json({}, 404);
    });
    const gitea: GitForgeAccount = {
      ...gh,
      kind: "gitea",
      apiBaseUrl: "https://git.example/api/v1",
    };
    await forge.commitFileToNewBranch(gitea, "acme", "api", input);
    const created = calls.at(-1)!;
    expect(created.method).toBe("POST");
    expect(created.url).toBe("https://git.example/api/v1/repos/acme/api/contents/REVIEW.md");
    expect(created.body).toMatchObject({
      branch: "main",
      new_branch: input.branch,
      message: input.message,
    });
    expect(created.body).not.toHaveProperty("sha");
    expect(Buffer.from(String(created.body!.content), "base64").toString("utf8")).toBe(
      "# Review\n",
    );

    existing.blob = "blob7";
    await forge.commitFileToNewBranch({ ...gitea, kind: "forgejo" }, "acme", "api", input);
    expect(calls.at(-1)).toMatchObject({ method: "PUT", body: { sha: "blob7" } });
    await expect(
      forge.commitFileToNewBranch(gitea, "acme", "api", { ...input, expectNew: true }),
    ).rejects.toThrow("exists on main");
  });

  it("Bitbucket: one form post commits the file on a new branch from base's head", async () => {
    let exists = false;
    const { forge, calls } = client((call) => {
      if (call.url.endsWith("/refs/branches/main")) return json({ target: { hash: "base9" } });
      if (call.url.includes("/src/base9/REVIEW.md?format=meta")) {
        return exists ? json({ type: "commit_file" }) : json({ type: "error" }, 404);
      }
      if (call.url.endsWith("/repositories/acme/api/src"))
        return new Response(null, { status: 201 });
      return json({}, 404);
    });
    const bitbucket: GitForgeAccount = {
      ...gh,
      kind: "bitbucket",
      apiBaseUrl: "https://api.bitbucket.org/2.0",
    };
    await forge.commitFileToNewBranch(bitbucket, "acme", "api", input);
    const post = calls.at(-1)!;
    expect(post.method).toBe("POST");
    const form = new URLSearchParams(post.raw);
    expect(form.get("branch")).toBe(input.branch);
    expect(form.get("parents")).toBe("base9");
    expect(form.get("message")).toBe(input.message);
    expect(form.get("REVIEW.md")).toBe("# Review\n");

    exists = true;
    calls.length = 0;
    await expect(
      forge.commitFileToNewBranch(bitbucket, "acme", "api", { ...input, expectNew: true }),
    ).rejects.toThrow("exists on main");
    expect(calls.some((row) => row.url.endsWith("/src"))).toBe(false);
  });

  it("is not offered on Azure DevOps", async () => {
    const { forge } = client(() => json({}));
    await expect(
      forge.commitFileToNewBranch({ ...gh, kind: "azuredevops" }, "acme", "api", input),
    ).rejects.toThrow("not supported on azuredevops");
  });
});

describe("pull labels", () => {
  it("maps labels on GitHub and GitLab pulls", async () => {
    const { forge } = client((call) => {
      if (call.url.endsWith("/repos/acme/api/pulls/7")) {
        return json({
          number: 7,
          title: "t",
          state: "open",
          head: { ref: "f", sha: "abc" },
          base: { ref: "main" },
          labels: [{ name: "no-review" }, { name: "bug" }],
        });
      }
      if (call.url.endsWith("/merge_requests/3")) {
        return json({ iid: 3, title: "t", state: "opened", labels: ["skip-review"] });
      }
      if (call.url.includes("graphql")) return json({ data: {} });
      return json(call.url.includes("/status") || call.url.includes("check-runs") ? {} : []);
    });
    expect((await forge.getPull(gh, "acme", "api", 7)).labels).toEqual(["no-review", "bug"]);
    expect((await forge.getPull(gl, "acme", "svc", 3)).labels).toEqual(["skip-review"]);
  });
});
