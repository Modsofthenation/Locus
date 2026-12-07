/**
 * `locus reviewers list|export|import`: move Slack PR reviewers between machines, for example
 * from the desktop app to an always-on server. Guide: docs/slack-reviewer-hosting.md.
 */
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  parseSlackReviewerExport,
  selectSlackReviewers,
  type LocusConfig,
  type SlackReviewer,
  type SlackReviewerExportFile,
  type SlackReviewerHealthReport,
} from "@locus/shared";
import { UsageError, flagBool, flagStr, need } from "./args.js";
import type { Ctx } from "./commands.js";
import { CliExitError } from "./exit.js";
import { formatTable, printJson } from "./format.js";

async function loadConfig(ctx: Ctx): Promise<LocusConfig> {
  return ctx.client.get<LocusConfig>("/api/config");
}

/** `locus reviewers list` */
export async function cmdReviewersList(ctx: Ctx): Promise<void> {
  const rows = (await loadConfig(ctx)).slackReviewers ?? [];
  if (ctx.json) return printJson(ctx.writeln, rows);
  ctx.writeln(
    formatTable(rows, [
      { key: "id", header: "ID", value: (row) => row.id },
      { key: "name", header: "NAME", value: (row) => row.name },
      { key: "channel", header: "CHANNEL", value: (row) => row.channelId || "-" },
      {
        key: "here",
        header: "RUNS HERE",
        value: (row) =>
          row.hostedElsewhere ? `no (on ${row.hostedElsewhere.host})` : row.enabled ? "yes" : "off",
      },
    ]),
  );
}

/**
 * `locus reviewers export [name|id …] [--out file] [--to host] [--keep-running]`
 *
 * Writes the reviewers (no secrets). Unless `--keep-running`, the control plane turns them off
 * here and marks them `hostedElsewhere`, so the two machines can't double-post.
 */
export async function cmdReviewersExport(ctx: Ctx): Promise<void> {
  const keep = flagBool(ctx.flags, "keep-running");
  const host = flagStr(ctx.flags, "to") ?? "a server";
  const config = await loadConfig(ctx);
  const all = config.slackReviewers ?? [];
  if (!all.length) throw new UsageError("No Slack reviewers to export.");
  let picked: SlackReviewer[];
  try {
    picked = selectSlackReviewers(all, ctx.args);
  } catch (err) {
    throw new UsageError(err instanceof Error ? err.message : String(err));
  }
  const file = await ctx.client.post<SlackReviewerExportFile>("/api/slack/reviewers/export", {
    ids: picked.map((row) => row.id),
    host,
    keepRunning: keep,
  });
  const body = `${JSON.stringify(file, null, 2)}\n`;
  const out = flagStr(ctx.flags, "out");
  if (!out) ctx.write(body);
  else await writeFile(resolve(out), body, { mode: 0o600 });
  if (ctx.json && out) {
    printJson(ctx.writeln, { out: resolve(out), marked: !keep, secrets: file.secrets });
    return;
  }
  // With no --out the file is on stdout, so notes go to stderr.
  const note = out ? ctx.writeln : ctx.err;
  const count = `${file.reviewers.length} reviewer${file.reviewers.length === 1 ? "" : "s"}`;
  if (out) note(`Wrote ${count} to ${resolve(out)}`);
  note(
    keep
      ? "They still run here. Don't import them on another machine while this one runs them, or every review is posted twice."
      : `Stopped them here (marked as running on ${host}). Import the file there with \`locus reviewers import\`.`,
  );
  note("The file has no secrets. Set these on the other machine:");
  for (const name of file.secrets) note(`  ${name}`);
}

/** `locus reviewers import <file>`: add or replace reviewers by id; clears any `hostedElsewhere`. */
export async function cmdReviewersImport(ctx: Ctx): Promise<void> {
  const path = resolve(need(ctx.args, 0, "export file (locus reviewers import <file>)"));
  let file: SlackReviewerExportFile;
  try {
    file = parseSlackReviewerExport(JSON.parse(await readFile(path, "utf8")));
  } catch (err) {
    throw new UsageError(`${path}: ${err instanceof Error ? err.message : String(err)}`);
  }
  const result = await ctx.client.post<{ added: string[]; replaced: string[]; notes: string[] }>(
    "/api/slack/reviewers/import",
    file,
  );
  if (ctx.json) return printJson(ctx.writeln, result);
  if (result.added.length) ctx.writeln(`Added: ${result.added.join(", ")}`);
  if (result.replaced.length) ctx.writeln(`Replaced: ${result.replaced.join(", ")}`);
  for (const line of result.notes) ctx.writeln(line);
  ctx.writeln("Check each one with `locus reviewers health <name>`.");
}

/** `locus reviewers health [name|id …]`: the setup health check, for machines with no UI. */
export async function cmdReviewersHealth(ctx: Ctx): Promise<void> {
  const all = (await loadConfig(ctx)).slackReviewers ?? [];
  let picked: SlackReviewer[];
  try {
    picked = selectSlackReviewers(all, ctx.args);
  } catch (err) {
    throw new UsageError(err instanceof Error ? err.message : String(err));
  }
  const reports = await Promise.all(
    picked.map((row) =>
      ctx.client.get<SlackReviewerHealthReport>(
        `/api/slack/reviewers/${encodeURIComponent(row.id)}/health`,
      ),
    ),
  );
  if (ctx.json) return printJson(ctx.writeln, reports);
  reports.forEach((report, i) => {
    ctx.writeln(`${picked[i]!.name}: ${report.status}`);
    for (const row of report.checks) {
      if (row.status === "ok") continue;
      ctx.writeln(`  ${row.status} ${row.title}: ${row.detail}`);
      if (row.fix) ctx.writeln(`       ${row.fix}`);
    }
  });
  if (reports.some((report) => report.status === "fail")) throw new CliExitError(1, "");
}
