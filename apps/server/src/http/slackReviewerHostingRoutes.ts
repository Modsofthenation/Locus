import type { Hono } from "hono";
import {
  MAX_SLACK_REVIEWERS,
  buildSlackReviewerExport,
  markSlackReviewersHostedElsewhere,
  mergeSlackReviewerImport,
  parseSlackReviewer,
  parseSlackReviewerExport,
  selectSlackReviewers,
} from "@locus/shared";
import { redactConfig } from "../core/redact.js";
import type { JsonStore } from "../core/store.js";
import { errorMessage } from "./sessionJson.js";

/**
 * Move Slack reviewers between machines (`locus reviewers export|import`). Export marks the
 * reviewers `hostedElsewhere` so this machine stops running them; import is the only way to
 * clear that mark (a Settings save keeps it). See docs/slack-reviewer-hosting.md.
 */
export function registerSlackReviewerHostingRoutes(
  app: Hono,
  store: Pick<JsonStore, "loadConfig" | "saveConfig">,
): void {
  /**
   * `{ ids?: string[], host?: string, keepRunning?: boolean }` → the export file (no secrets).
   * Without `keepRunning` the exported reviewers are turned off here and marked.
   */
  app.post("/api/slack/reviewers/export", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      ids?: unknown;
      host?: unknown;
      keepRunning?: unknown;
    };
    const ids = Array.isArray(body.ids) ? body.ids.filter((id) => typeof id === "string") : [];
    try {
      const config = await store.loadConfig();
      const all = config.slackReviewers ?? [];
      if (!all.length) return c.json({ error: "No Slack reviewers to export" }, 400);
      const picked = selectSlackReviewers(all, ids);
      const file = buildSlackReviewerExport(redactConfig(config), picked);
      if (body.keepRunning !== true) {
        const host = typeof body.host === "string" ? body.host : "";
        await store.saveConfig({
          ...config,
          slackReviewers: markSlackReviewersHostedElsewhere(
            all,
            picked.map((row) => row.id),
            host,
          ),
        });
      }
      return c.json(file);
    } catch (err) {
      return c.json({ error: errorMessage(err) }, 400);
    }
  });

  /** Body: an export file. Adds or replaces reviewers by id. `{ added, replaced, notes }`. */
  app.post("/api/slack/reviewers/import", async (c) => {
    try {
      const file = parseSlackReviewerExport(await c.req.json().catch(() => undefined));
      const config = await store.loadConfig();
      const result = mergeSlackReviewerImport(
        config.slackReviewers ?? [],
        file,
        config.providers,
        parseSlackReviewer,
      );
      if (result.reviewers.length > MAX_SLACK_REVIEWERS) {
        return c.json(
          { error: `At most ${MAX_SLACK_REVIEWERS} reviewers per machine. Remove some first.` },
          400,
        );
      }
      await store.saveConfig({ ...config, slackReviewers: result.reviewers });
      return c.json({ added: result.added, replaced: result.replaced, notes: result.notes });
    } catch (err) {
      return c.json({ error: errorMessage(err) }, 400);
    }
  });
}
