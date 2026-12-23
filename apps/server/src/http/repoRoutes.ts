import { riskGateRefusal } from "@locus/shared";
import { RiskGateError } from "../session/riskGate.js";
import type { Context, Hono } from "hono";
import type { CreateSessionInput } from "@locus/shared";
import {
  isIssueState,
  parseIssueListState,
  parsePullListState,
  parsePullMergeMethod,
  parsePullReviewComments,
  wantsFreshPulls,
} from "@locus/shared";
import { parseCreateLinkedRepo, parsePatchLinkedRepo, type RepoService } from "../git/repos.js";
import { errorMessage } from "./sessionJson.js";

function repoError(err: unknown): { message: string; status: 400 | 404 } {
  const message = errorMessage(err);
  return {
    message,
    status:
      message === "Unknown linked repo" || message === "Unknown change stack revision" ? 404 : 400,
  };
}

export function registerRepoRoutes(app: Hono, repos: RepoService | undefined): void {
  /** One repo call as a JSON answer. `:number`, when the path has it, is checked first. */
  async function answer(
    c: Context,
    run: (number: number) => Promise<object>,
    status: 200 | 201 = 200,
  ): Promise<Response> {
    if (!repos) return c.json({ error: "Repos unavailable" }, 503);
    const raw = c.req.param("number");
    const number = Number(raw ?? 0);
    if (raw !== undefined && (!Number.isInteger(number) || number <= 0)) {
      const kind = c.req.path.includes("/issues/") ? "issue" : "pull";
      return c.json({ error: `Invalid ${kind} number` }, 400);
    }
    try {
      return c.json(await run(number), status);
    } catch (err) {
      const failed = repoError(err);
      return c.json({ error: failed.message }, failed.status);
    }
  }

  app.get("/api/repos", async (c) => {
    if (!repos) return c.json({ error: "Repos unavailable" }, 503);
    return c.json(await repos.list());
  });

  app.post("/api/repos", async (c) => {
    if (!repos) return c.json({ error: "Repos unavailable" }, 503);
    try {
      return c.json(await repos.link(parseCreateLinkedRepo(await c.req.json())), 201);
    } catch (err) {
      return c.json({ error: errorMessage(err) }, 400);
    }
  });

  app.post("/api/repos/import", async (c) => {
    if (!repos) return c.json({ error: "Repos unavailable" }, 503);
    try {
      return c.json({ accounts: await repos.importFromForges() });
    } catch (err) {
      return c.json({ error: errorMessage(err) }, 400);
    }
  });

  app.get("/api/repos/:id", async (c) => {
    if (!repos) return c.json({ error: "Repos unavailable" }, 503);
    const repo = await repos.get(c.req.param("id"));
    if (!repo) return c.json({ error: "Not found" }, 404);
    return c.json(repo);
  });

  app.get("/api/repos/:id/about", async (c) => {
    if (!repos) return c.json({ error: "Repos unavailable" }, 503);
    try {
      return c.json(await repos.about(c.req.param("id")));
    } catch (err) {
      const { message, status } = repoError(err);
      return c.json({ error: message }, status);
    }
  });

  app.get("/api/repos/:id/branches", async (c) => {
    if (!repos) return c.json({ error: "Repos unavailable" }, 503);
    try {
      return c.json(await repos.listBranches(c.req.param("id")));
    } catch (err) {
      const { message, status } = repoError(err);
      return c.json({ error: message }, status);
    }
  });

  app.get("/api/repos/:id/tree", (c) =>
    answer(c, () =>
      repos!.tree(c.req.param("id"), c.req.query("ref"), {
        fresh: wantsFreshPulls(c.req.query("fresh")),
      }),
    ),
  );

  app.get("/api/repos/:id/file", (c) =>
    answer(c, () => repos!.file(c.req.param("id"), c.req.query("path") ?? "", c.req.query("ref"))),
  );

  app.get("/api/repos/:id/commits", (c) =>
    answer(c, () =>
      repos!.commits(c.req.param("id"), {
        ref: c.req.query("ref"),
        path: c.req.query("path"),
        max: Math.min(100, Math.max(1, Math.round(Number(c.req.query("max")) || 20))),
      }),
    ),
  );

  app.post("/api/repos/:id/issues", (c) =>
    answer(c, async () => {
      const body = (await c.req.json()) as Record<string, unknown>;
      return repos!.createIssue(c.req.param("id"), {
        title: typeof body.title === "string" ? body.title : "",
        body: typeof body.body === "string" ? body.body : undefined,
        labels: Array.isArray(body.labels)
          ? body.labels.filter((label): label is string => typeof label === "string")
          : undefined,
      });
    }),
  );

  app.patch("/api/repos/:id/issues/:number", (c) =>
    answer(c, async (number) => {
      const body = (await c.req.json()) as { state?: unknown };
      if (!isIssueState(body.state)) throw new Error("State must be open or closed");
      return repos!.setIssueState(c.req.param("id"), number, body.state);
    }),
  );

  app.post("/api/repos/:id/issues/:number/fix", (c) =>
    answer(
      c,
      async (number) => {
        const body = (await c.req.json().catch(() => ({}))) as {
          runtime?: unknown;
          hostDir?: unknown;
        };
        const runtime =
          body.runtime === "docker" || body.runtime === "host" || body.runtime === "vm"
            ? body.runtime
            : undefined;
        const { session } = await repos!.startIssueSession(c.req.param("id"), number, {
          runtime,
          hostDir: typeof body.hostDir === "string" ? body.hostDir : undefined,
        });
        return session;
      },
      201,
    ),
  );

  app.get("/api/repos/:id/pulls/:number/ci", (c) =>
    answer(c, (number) => repos!.ciReport(c.req.param("id"), number)),
  );

  app.patch("/api/repos/:id/pulls/:number", (c) =>
    answer(c, async (number) => {
      const body = (await c.req.json()) as { state?: unknown; draft?: unknown };
      return repos!.updatePull(c.req.param("id"), number, {
        state: body.state === "open" || body.state === "closed" ? body.state : undefined,
        draft: typeof body.draft === "boolean" ? body.draft : undefined,
      });
    }),
  );

  app.patch("/api/repos/:id", async (c) => {
    if (!repos) return c.json({ error: "Repos unavailable" }, 503);
    try {
      return c.json(await repos.patch(c.req.param("id"), parsePatchLinkedRepo(await c.req.json())));
    } catch (err) {
      const { message, status } = repoError(err);
      return c.json({ error: message }, status);
    }
  });

  app.delete("/api/repos/:id", async (c) => {
    if (!repos) return c.json({ error: "Repos unavailable" }, 503);
    try {
      await repos.delete(c.req.param("id"));
      return c.json({ ok: true });
    } catch (err) {
      const { message, status } = repoError(err);
      return c.json({ error: message }, status);
    }
  });

  app.post("/api/repos/:id/refresh", async (c) => {
    if (!repos) return c.json({ error: "Repos unavailable" }, 503);
    try {
      return c.json(await repos.refresh(c.req.param("id")));
    } catch (err) {
      const { message, status } = repoError(err);
      return c.json({ error: message }, status);
    }
  });

  app.get("/api/repos/:id/issues", async (c) => {
    if (!repos) return c.json({ error: "Repos unavailable" }, 503);
    const state = parseIssueListState(c.req.query("state"));
    try {
      return c.json(
        await repos.listIssues(c.req.param("id"), state, {
          fresh: wantsFreshPulls(c.req.query("fresh")),
        }),
      );
    } catch (err) {
      const { message, status } = repoError(err);
      return c.json({ error: message }, status);
    }
  });

  app.get("/api/repos/:id/issues/:number", async (c) => {
    if (!repos) return c.json({ error: "Repos unavailable" }, 503);
    const number = Number(c.req.param("number"));
    if (!Number.isInteger(number) || number <= 0)
      return c.json({ error: "Invalid issue number" }, 400);
    try {
      return c.json(
        await repos.getIssue(c.req.param("id"), number, {
          fresh: wantsFreshPulls(c.req.query("fresh")),
        }),
      );
    } catch (err) {
      const { message, status } = repoError(err);
      return c.json({ error: message }, status);
    }
  });

  app.post("/api/repos/:id/issues/:number/comments", async (c) => {
    if (!repos) return c.json({ error: "Repos unavailable" }, 503);
    const number = Number(c.req.param("number"));
    if (!Number.isInteger(number) || number <= 0)
      return c.json({ error: "Invalid issue number" }, 400);
    try {
      const body = (await c.req.json()) as { body?: string };
      return c.json(
        await repos.commentIssue(c.req.param("id"), number, {
          body: typeof body.body === "string" ? body.body : "",
        }),
      );
    } catch (err) {
      const { message, status } = repoError(err);
      return c.json({ error: message }, status);
    }
  });

  app.get("/api/repos/:id/pulls", async (c) => {
    if (!repos) return c.json({ error: "Repos unavailable" }, 503);
    const state = parsePullListState(c.req.query("state"));
    try {
      return c.json(
        await repos.listPulls(c.req.param("id"), state, {
          fresh: wantsFreshPulls(c.req.query("fresh")),
        }),
      );
    } catch (err) {
      const { message, status } = repoError(err);
      return c.json({ error: message }, status);
    }
  });

  app.get("/api/repos/:id/pulls/:number", async (c) => {
    if (!repos) return c.json({ error: "Repos unavailable" }, 503);
    const number = Number(c.req.param("number"));
    if (!Number.isInteger(number) || number <= 0)
      return c.json({ error: "Invalid pull number" }, 400);
    try {
      return c.json(
        await repos.getPull(c.req.param("id"), number, {
          fresh: wantsFreshPulls(c.req.query("fresh")),
        }),
      );
    } catch (err) {
      const { message, status } = repoError(err);
      return c.json({ error: message }, status);
    }
  });

  app.post("/api/repos/:id/pulls/:number/comments", async (c) => {
    if (!repos) return c.json({ error: "Repos unavailable" }, 503);
    const number = Number(c.req.param("number"));
    if (!Number.isInteger(number) || number <= 0)
      return c.json({ error: "Invalid pull number" }, 400);
    try {
      const body = (await c.req.json()) as {
        body?: string;
        path?: string;
        line?: number;
        side?: "LEFT" | "RIGHT";
        threadId?: string;
      };
      return c.json(
        await repos.comment(c.req.param("id"), number, {
          body: typeof body.body === "string" ? body.body : "",
          path: typeof body.path === "string" ? body.path : undefined,
          line: typeof body.line === "number" ? body.line : undefined,
          side: body.side === "LEFT" || body.side === "RIGHT" ? body.side : undefined,
          threadId: typeof body.threadId === "string" && body.threadId ? body.threadId : undefined,
        }),
      );
    } catch (err) {
      const { message, status } = repoError(err);
      return c.json({ error: message }, status);
    }
  });

  app.post("/api/repos/:id/pulls/:number/reviews", async (c) => {
    if (!repos) return c.json({ error: "Repos unavailable" }, 503);
    const number = Number(c.req.param("number"));
    if (!Number.isInteger(number) || number <= 0)
      return c.json({ error: "Invalid pull number" }, 400);
    try {
      const body = (await c.req.json()) as {
        body?: string;
        event?: "COMMENT" | "APPROVE" | "REQUEST_CHANGES";
        comments?: unknown;
        commitId?: string;
      };
      return c.json(
        await repos.review(c.req.param("id"), number, {
          body: typeof body.body === "string" ? body.body : "",
          event: body.event,
          comments: parsePullReviewComments(body.comments),
          commitId: typeof body.commitId === "string" ? body.commitId : undefined,
        }),
      );
    } catch (err) {
      const { message, status } = repoError(err);
      return c.json({ error: message }, status);
    }
  });

  app.post("/api/repos/:id/pulls/:number/merge", async (c) => {
    if (!repos) return c.json({ error: "Repos unavailable" }, 503);
    const number = Number(c.req.param("number"));
    if (!Number.isInteger(number) || number <= 0)
      return c.json({ error: "Invalid pull number" }, 400);
    const body = (await c.req.json().catch(() => ({}))) as {
      approveRisk?: boolean;
      requestApproval?: boolean;
      method?: unknown;
    };
    const method = parsePullMergeMethod(body.method);
    try {
      return c.json(
        await repos.merge(c.req.param("id"), number, {
          approveRisk: body.approveRisk === true,
          method,
        }),
      );
    } catch (err) {
      if (err instanceof RiskGateError) {
        if (body.requestApproval === true) {
          const queued = await repos.requestMergeApproval(c.req.param("id"), number, method);
          return c.json(
            {
              pending: true,
              sessionId: queued.sessionId,
              toolCallId: queued.toolCallId,
              ...riskGateRefusal(queued.gate),
            },
            202,
          );
        }
        return c.json(riskGateRefusal(err.gate), 409);
      }
      const { message, status } = repoError(err);
      return c.json({ error: message }, status);
    }
  });

  app.put("/api/repos/:id/pulls/:number/files/viewed", async (c) => {
    if (!repos) return c.json({ error: "Repos unavailable" }, 503);
    const number = Number(c.req.param("number"));
    if (!Number.isInteger(number) || number <= 0)
      return c.json({ error: "Invalid pull number" }, 400);
    try {
      const body = (await c.req.json().catch(() => ({}))) as { path?: unknown; viewed?: unknown };
      const path = typeof body.path === "string" ? body.path : "";
      return c.json(
        await repos.setFileViewed(c.req.param("id"), number, path, body.viewed !== false),
      );
    } catch (err) {
      const { message, status } = repoError(err);
      return c.json({ error: message }, status);
    }
  });

  app.get("/api/repos/:id/pulls/:number/loadpath", async (c) => {
    if (!repos) return c.json({ error: "Repos unavailable" }, 503);
    const number = Number(c.req.param("number"));
    if (!Number.isInteger(number) || number <= 0)
      return c.json({ error: "Invalid pull number" }, 400);
    try {
      return c.json(await repos.getLoadPath(c.req.param("id"), number));
    } catch (err) {
      const { message, status } = repoError(err);
      return c.json({ error: message }, status);
    }
  });

  app.patch("/api/repos/:id/pulls/:number/loadpath", async (c) => {
    if (!repos) return c.json({ error: "Repos unavailable" }, 503);
    const number = Number(c.req.param("number"));
    if (!Number.isInteger(number) || number <= 0)
      return c.json({ error: "Invalid pull number" }, 400);
    try {
      const body = (await c.req.json().catch(() => ({}))) as { notes?: string };
      return c.json(
        await repos.patchLoadPathNotes(
          c.req.param("id"),
          number,
          typeof body.notes === "string" ? body.notes : "",
        ),
      );
    } catch (err) {
      const { message, status } = repoError(err);
      return c.json({ error: message }, status);
    }
  });

  app.get("/api/repos/:id/pulls/:number/changestack/revisions", async (c) => {
    if (!repos) return c.json({ error: "Repos unavailable" }, 503);
    const number = Number(c.req.param("number"));
    if (!Number.isInteger(number) || number <= 0)
      return c.json({ error: "Invalid pull number" }, 400);
    try {
      return c.json({
        revisions: await repos.listChangeStackRevisions(c.req.param("id"), number),
      });
    } catch (err) {
      const { message, status } = repoError(err);
      return c.json({ error: message }, status);
    }
  });

  app.get("/api/repos/:id/pulls/:number/changestack", async (c) => {
    if (!repos) return c.json({ error: "Repos unavailable" }, 503);
    const number = Number(c.req.param("number"));
    if (!Number.isInteger(number) || number <= 0)
      return c.json({ error: "Invalid pull number" }, 400);
    try {
      return c.json(
        await repos.getChangeStack(c.req.param("id"), number, {
          fresh: wantsFreshPulls(c.req.query("fresh")),
          sha: c.req.query("sha") || undefined,
        }),
      );
    } catch (err) {
      const { message, status } = repoError(err);
      return c.json({ error: message }, status);
    }
  });

  app.post("/api/repos/:id/pulls/:number/changestack", async (c) => {
    if (!repos) return c.json({ error: "Repos unavailable" }, 503);
    const number = Number(c.req.param("number"));
    if (!Number.isInteger(number) || number <= 0)
      return c.json({ error: "Invalid pull number" }, 400);
    try {
      const body = (await c.req.json().catch(() => ({}))) as { fresh?: unknown };
      const fresh = body.fresh === false ? false : true;
      return c.json(
        await repos.getChangeStack(c.req.param("id"), number, { fresh, summarize: true }),
      );
    } catch (err) {
      const { message, status } = repoError(err);
      return c.json({ error: message }, status);
    }
  });

  app.post("/api/repos/:id/agents", async (c) => {
    if (!repos) return c.json({ error: "Repos unavailable" }, 503);
    try {
      const input = (await c.req.json().catch(() => ({}))) as Partial<CreateSessionInput> & {
        reuse?: boolean;
      };
      const { session } = await repos.startAgent(c.req.param("id"), input);
      return c.json(session, 201);
    } catch (err) {
      const { message, status } = repoError(err);
      return c.json({ error: message }, status);
    }
  });

  app.post("/api/repos/:id/setup-environment", async (c) => {
    if (!repos) return c.json({ error: "Repos unavailable" }, 503);
    try {
      const { session } = await repos.startSetupSession(c.req.param("id"));
      return c.json(session, 201);
    } catch (err) {
      const { message, status } = repoError(err);
      return c.json({ error: message }, status);
    }
  });

  app.post("/api/repos/:id/garden", async (c) => {
    if (!repos) return c.json({ error: "Repos unavailable" }, 503);
    const body = (await c.req.json().catch(() => ({}))) as {
      number?: unknown;
      focus?: unknown;
      runtime?: unknown;
      hostDir?: unknown;
    };
    const number =
      body.number === undefined || body.number === null ? undefined : Number(body.number);
    if (number !== undefined && (!Number.isInteger(number) || number <= 0))
      return c.json({ error: "Invalid pull number" }, 400);
    if (body.runtime !== undefined && body.runtime !== "docker" && body.runtime !== "host")
      return c.json({ error: "Runtime must be docker or host" }, 400);
    if (body.hostDir !== undefined && typeof body.hostDir !== "string")
      return c.json({ error: "hostDir must be a folder path" }, 400);
    try {
      const { session } = await repos.startGardenSession(c.req.param("id"), {
        number,
        focus: typeof body.focus === "string" ? body.focus.slice(0, 2_000) : undefined,
        runtime: body.runtime,
        hostDir: body.hostDir,
      });
      return c.json(session, 201);
    } catch (err) {
      const { message, status } = repoError(err);
      return c.json({ error: message }, status);
    }
  });

  app.get("/api/repos/:id/architecture", async (c) => {
    if (!repos) return c.json({ error: "Repos unavailable" }, 503);
    try {
      return c.json(await repos.architecture(c.req.param("id")));
    } catch (err) {
      const { message, status } = repoError(err);
      return c.json({ error: message }, status);
    }
  });

  app.post("/api/repos/:id/architecture/suggest", async (c) => {
    if (!repos) return c.json({ error: "Repos unavailable" }, 503);
    const body = (await c.req.json().catch(() => ({}))) as { scope?: unknown; target?: unknown };
    try {
      const { session } = await repos.startArchitectureSession(c.req.param("id"), body);
      return c.json(session, 201);
    } catch (err) {
      const { message, status } = repoError(err);
      return c.json({ error: message }, status);
    }
  });

  app.post("/api/repos/:id/pulls/:number/review-session", async (c) => {
    if (!repos) return c.json({ error: "Repos unavailable" }, 503);
    const number = Number(c.req.param("number"));
    if (!Number.isInteger(number) || number <= 0)
      return c.json({ error: "Invalid pull number" }, 400);
    try {
      const body = (await c.req.json().catch(() => ({}))) as {
        providerId?: unknown;
        model?: unknown;
        maxUsd?: unknown;
      };
      const { session } = await repos.startReviewSession(c.req.param("id"), number, {
        providerId: typeof body.providerId === "string" ? body.providerId : undefined,
        model: typeof body.model === "string" ? body.model : undefined,
        maxUsd: typeof body.maxUsd === "number" ? body.maxUsd : undefined,
      });
      return c.json(session, 201);
    } catch (err) {
      const { message, status } = repoError(err);
      return c.json({ error: message }, status);
    }
  });

  app.post("/api/repos/:id/pulls/:number/fix-session", async (c) => {
    if (!repos) return c.json({ error: "Repos unavailable" }, 503);
    const number = Number(c.req.param("number"));
    if (!Number.isInteger(number) || number <= 0)
      return c.json({ error: "Invalid pull number" }, 400);
    try {
      const { session } = await repos.startFixSession(c.req.param("id"), number);
      return c.json(session, 201);
    } catch (err) {
      const { message, status } = repoError(err);
      return c.json({ error: message }, status);
    }
  });
}
