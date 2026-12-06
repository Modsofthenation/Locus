import type { Hono } from "hono";
import type { LocusFixInput } from "@locus/shared";
import { isLocalOperator } from "../core/localguard.js";
import { startLocusFix, type LocusFixDeps } from "../session/locusFix.js";
import { errorJson } from "./sessionJson.js";

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

/**
 * `POST /api/locus-fix`: a Host agent on a worktree of the Locus source that triages a failed
 * run and fixes Locus only when the cause is in Locus. Desktop-only: it writes to this disk.
 */
export function registerLocusFixRoutes(
  app: Hono,
  deps: LocusFixDeps & { peerAddress?: (c: import("hono").Context) => string | undefined },
): void {
  const inflight = new Set<string>();
  app.post("/api/locus-fix", async (c) => {
    if (!isLocalOperator(c, deps.peerAddress)) {
      return c.json({ error: "Fixing Locus is desktop-only" }, 403);
    }
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const input: LocusFixInput = {
      sessionId: text(body.sessionId),
      error: text(body.error),
      context: text(body.context),
      source: text(body.source),
      note: text(body.note),
      providerId: text(body.providerId),
      model: text(body.model),
      appVersion: text(body.appVersion),
      surface: body.surface === "swarm" || body.surface === "developer" ? body.surface : undefined,
    };
    const key = input.sessionId ?? "";
    if (inflight.has(key)) return c.json({ error: "A fix is already starting for this run" }, 409);
    inflight.add(key);
    try {
      return c.json(await startLocusFix(deps, input), 201);
    } catch (err) {
      return errorJson(c, err);
    } finally {
      inflight.delete(key);
    }
  });
}
