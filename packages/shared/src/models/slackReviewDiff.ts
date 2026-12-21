/**
 * Review globs, diff compaction (filtering, trimming, line annotation) and splitting a large PR
 * into parts. Re-exported from `./slackReviewer.ts`.
 */
import type { PullFile } from "./repo.js";
import { mergeSlackReviewTriage } from "./slackReviewTriage.js";
import { mergeSlackReleaseNotes } from "./slackReviewReleaseNote.js";
import {
  DEFAULT_REVIEW_IGNORE_GLOBS,
  SLACK_REVIEWER_LIMITS,
  type SlackReviewer,
  type SlackReviewVerdict,
} from "./slackReviewerConfig.js";
import type { SlackReviewResult } from "./slackReviewResult.js";

// ---------------------------------------------------------------------------------------------
// Globs

const globCache = new Map<string, RegExp>();

/** `**` crosses folders, `*` and `?` do not. A pattern without `/` matches the basename. */
export function reviewGlobToRegExp(glob: string): RegExp {
  const cached = globCache.get(glob);
  if (cached) return cached;
  let out = "";
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i]!;
    if (ch === "*") {
      if (glob[i + 1] === "*") {
        i++;
        if (glob[i + 1] === "/") {
          i++;
          out += "(?:.*/)?";
        } else {
          out += ".*";
        }
      } else {
        out += "[^/]*";
      }
    } else if (ch === "?") {
      out += "[^/]";
    } else {
      out += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  const re = new RegExp(`^${out}$`, "i");
  globCache.set(glob, re);
  return re;
}

export function reviewPathMatchesGlob(path: string, glob: string): boolean {
  const re = reviewGlobToRegExp(glob);
  if (glob.includes("/")) return re.test(path);
  return re.test(path.split("/").at(-1) ?? path);
}

// ---------------------------------------------------------------------------------------------
// Diff compaction

export interface CompactDiff {
  /** Annotated diff text for the prompt. */
  text: string;
  /** Files with a patch included (fully or truncated). */
  reviewed: string[];
  /** Matched an ignore glob. */
  ignored: string[];
  /** Did not fit in the diff budget. */
  omitted: string[];
  /** Per-file patch cut short. */
  truncated: string[];
  /** New-file line numbers shown per path: valid targets for inline comments. */
  commentable: Map<string, Set<number>>;
}

interface Hunk {
  newStart: number;
  lines: string[];
}

export function parseHunks(patch: string): Hunk[] {
  const hunks: Hunk[] = [];
  let current: Hunk | undefined;
  for (const line of patch.split("\n")) {
    const header = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (header) {
      current = { newStart: Number(header[1]), lines: [] };
      hunks.push(current);
      continue;
    }
    if (!current) continue;
    if (line.startsWith("\\")) continue; // "\ No newline at end of file"
    current.lines.push(line);
  }
  return hunks;
}

/**
 * Re-render a unified diff hunk-by-hunk with new-file line numbers, keeping only `context`
 * unchanged lines around each change. Format: `12+ code` added, `12  code` unchanged,
 * `  - code` removed, `…` skipped context.
 */
export function annotatePatch(
  patch: string,
  context: number,
): { text: string; lines: Set<number> } {
  const out: string[] = [];
  const lines = new Set<number>();
  for (const hunk of parseHunks(patch)) {
    const rows: Array<{ kind: "+" | "-" | " "; text: string; n?: number }> = [];
    let n = hunk.newStart;
    for (const raw of hunk.lines) {
      const kind = raw[0] === "+" ? "+" : raw[0] === "-" ? "-" : " ";
      const text = raw.slice(1);
      if (kind === "-") {
        rows.push({ kind, text });
      } else {
        rows.push({ kind, text, n });
        n++;
      }
    }
    const keep = new Array<boolean>(rows.length).fill(false);
    rows.forEach((row, i) => {
      if (row.kind === " ") return;
      for (let j = Math.max(0, i - context); j <= Math.min(rows.length - 1, i + context); j++) {
        keep[j] = true;
      }
    });
    let skipped = false;
    let wroteHeader = false;
    rows.forEach((row, i) => {
      if (!keep[i]) {
        skipped = true;
        return;
      }
      if (!wroteHeader) {
        out.push("@@");
        wroteHeader = true;
      } else if (skipped) {
        out.push("…");
      }
      skipped = false;
      if (row.kind === "-") {
        out.push(`  - ${row.text}`);
        return;
      }
      lines.add(row.n!);
      out.push(`${row.n}${row.kind === "+" ? "+" : " "} ${row.text}`);
    });
  }
  return { text: out.join("\n"), lines };
}

function changeSize(patch: string | undefined): { add: number; del: number } {
  let add = 0;
  let del = 0;
  for (const line of (patch ?? "").split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) add++;
    else if (line.startsWith("-") && !line.startsWith("---")) del++;
  }
  return { add, del };
}

const MIN_FILE_SLICE_CHARS = 600;

export function compactPullDiff(
  files: PullFile[],
  opts: Pick<SlackReviewer, "ignorePaths" | "maxDiffChars" | "maxFileChars" | "contextLines"> &
    Partial<Pick<SlackReviewer, "unlimitedTokens">>,
): CompactDiff {
  const maxDiffChars = opts.unlimitedTokens ? Infinity : opts.maxDiffChars;
  const maxFileChars = opts.unlimitedTokens ? Infinity : opts.maxFileChars;
  const globs = [...DEFAULT_REVIEW_IGNORE_GLOBS, ...opts.ignorePaths];
  const result: CompactDiff = {
    text: "",
    reviewed: [],
    ignored: [],
    omitted: [],
    truncated: [],
    commentable: new Map(),
  };
  const sections: string[] = [];
  const notes: string[] = [];
  let used = 0;
  for (const file of files) {
    if (globs.some((glob) => reviewPathMatchesGlob(file.path, glob))) {
      result.ignored.push(file.path);
      continue;
    }
    const rename =
      file.previousPath && file.previousPath !== file.path ? ` (from ${file.previousPath})` : "";
    if (file.status === "removed") {
      notes.push(`deleted: ${file.path}`);
      continue;
    }
    if (!file.patch?.trim()) {
      notes.push(`no patch (binary, too large, or rename only): ${file.path}${rename}`);
      continue;
    }
    const size = changeSize(file.patch);
    if (used >= maxDiffChars) {
      result.omitted.push(file.path);
      notes.push(`omitted (diff budget): ${file.path} +${size.add} -${size.del}`);
      continue;
    }
    const annotated = annotatePatch(file.patch, opts.contextLines);
    let body = annotated.text;
    const budget = Math.min(maxFileChars, maxDiffChars - used);
    if (budget < Math.min(body.length, MIN_FILE_SLICE_CHARS)) {
      // A few hundred characters of a file is noise, not review context.
      result.omitted.push(file.path);
      notes.push(`omitted (diff budget): ${file.path} +${size.add} -${size.del}`);
      continue;
    }
    let shown = annotated.lines;
    if (body.length > budget) {
      body = body.slice(0, budget);
      body = body.slice(0, Math.max(0, body.lastIndexOf("\n")));
      shown = new Set<number>();
      for (const line of body.split("\n")) {
        const n = /^(\d+)[+ ] /.exec(line);
        if (n) shown.add(Number(n[1]));
      }
      body += `\n… (truncated, ${size.add + size.del} changed lines in total)`;
      result.truncated.push(file.path);
    }
    const section = `### ${file.path}${rename} [${file.status} +${size.add} -${size.del}]\n${body}`;
    sections.push(section);
    used += section.length;
    result.reviewed.push(file.path);
    result.commentable.set(file.path, shown);
  }
  if (result.ignored.length) {
    notes.push(`ignored (generated / lockfile / binary): ${result.ignored.length} file(s)`);
  }
  result.text = [...sections, ...(notes.length ? ["### Not shown", ...notes] : [])].join("\n\n");
  return result;
}

// ---------------------------------------------------------------------------------------------
// Large PRs in parts

/**
 * Parts one large PR may be split into. Each part is a full model call. High enough that a PR of a
 * few hundred thousand tokens is reviewed in full; the cost cap still covers all parts together.
 */
export const SLACK_REVIEW_MAX_PARTS = 12;

/**
 * Split a diff that doesn't fit the budget into parts that each do, keeping related files
 * together: files are grouped by folder (a `__tests__` / `test` / `tests` folder counts as its
 * parent, so tests travel with the code they test), groups are taken in path order, and a new part
 * starts when the next group doesn't fit. A group bigger than a whole part is split file by file.
 * If grouping needs more than `maxParts` parts, files are packed tightly in path order instead.
 * Files that still don't fit stay listed by name in the last part. Deleted, binary and ignored
 * files are noted in the first part. One part when everything fits.
 */
export function planSlackReviewParts(
  files: PullFile[],
  budget: Parameters<typeof compactPullDiff>[1],
  maxParts = SLACK_REVIEW_MAX_PARTS,
): CompactDiff[] {
  const whole = compactPullDiff(files, budget);
  if (!whole.omitted.length || maxParts <= 1) return [whole];
  const reviewable = new Set([...whole.reviewed, ...whole.omitted]);
  const others = files.filter((file) => !reviewable.has(file.path));
  const sorted = files
    .filter((file) => reviewable.has(file.path))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const cap = budget.maxDiffChars;
  // What each file costs on its own (truncated to the per-file cap), plus the section separator.
  const size = new Map(
    sorted.map((file) => [file.path, compactPullDiff([file], budget).text.length + 2]),
  );

  const pack = (groups: PullFile[][]): PullFile[][] => {
    const bins: PullFile[][] = [];
    let current: PullFile[] = [];
    let used = 0;
    const add = (file: PullFile) => {
      const cost = size.get(file.path)!;
      if (current.length && used + cost > cap) {
        bins.push(current);
        current = [];
        used = 0;
      }
      current.push(file);
      used += cost;
    };
    for (const group of groups) {
      const total = group.reduce((sum, file) => sum + size.get(file.path)!, 0);
      if (total <= cap && current.length && used + total > cap) {
        bins.push(current);
        current = [];
        used = 0;
      }
      for (const file of group) add(file);
    }
    if (current.length) bins.push(current);
    return bins;
  };

  const byModule = new Map<string, PullFile[]>();
  for (const file of sorted) {
    const key = slackReviewModuleKey(file.path);
    byModule.set(key, [...(byModule.get(key) ?? []), file]);
  }
  const grouped = pack(
    [...byModule.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, g]) => g),
  );
  const bins = grouped.length <= maxParts ? grouped : pack(sorted.map((file) => [file]));

  const parts: CompactDiff[] = [];
  let carry: PullFile[] = [];
  let next = 0;
  while ((next < bins.length || carry.length) && parts.length < maxParts) {
    // The last part also takes every bin past the limit, so those files are listed by name.
    const last = parts.length === maxParts - 1;
    const batch = [...carry, ...(last ? bins.slice(next).flat() : (bins[next] ?? []))];
    next = last ? bins.length : next + 1;
    const part = compactPullDiff([...(parts.length ? [] : others), ...batch], budget);
    if (!part.reviewed.length) break;
    parts.push(part);
    // The size estimate can be a little off: whatever a part couldn't fit moves to the next one.
    const left = new Set(part.omitted);
    carry = batch.filter((file) => left.has(file.path));
  }
  return parts.length > 1 ? parts : [whole];
}

/** The folder a file belongs to for grouping review parts; a test folder counts as its parent. */
export function slackReviewModuleKey(path: string): string {
  const dirs = path.split("/").slice(0, -1);
  while (dirs.length && /^(__tests__|__test__|tests?|spec|__mocks__)$/i.test(dirs.at(-1)!)) {
    dirs.pop();
  }
  return dirs.join("/");
}

/** Says which part of a split PR one call sees, and which files the other parts cover. */
export function slackReviewPartNote(index: number, parts: CompactDiff[]): string {
  const others = parts.flatMap((part, i) => (i === index ? [] : part.reviewed));
  const list =
    others.slice(0, 40).join(", ") + (others.length > 40 ? `, … (${others.length - 40} more)` : "");
  return `This PR is too large for one review, so it is reviewed in ${parts.length} parts. This is part ${index + 1} of ${parts.length}. Review only the files in the diff below; other parts cover: ${list}. You may still read those files in the checkout for context. Keep the summary to this part, and don't say which part it is: the reply labels it.`;
}

/**
 * Merge per-part results into one: all comments (settling ranks and caps them later), the
 * strictest verdict, the part summaries one per line ("Part 2 of 4: …"), and an earlier finding
 * counted resolved only when no part says it is still open. A part whose reply couldn't be read
 * is `undefined`: the others keep their numbers, and its line says it was not reviewed.
 */
export function mergeSlackReviewResults(
  results: Array<SlackReviewResult | undefined>,
): SlackReviewResult {
  if (results.length === 1 && results[0]) return results[0];
  const read = results.filter((row): row is SlackReviewResult => Boolean(row));
  const rank: Record<SlackReviewVerdict, number> = { approve: 0, comment: 1, request_changes: 2 };
  // A part left unread can't vouch for its files: never approve on what the rest saw.
  const verdict = read.reduce<SlackReviewVerdict>(
    (worst, row) => (rank[row.verdict] > rank[worst] ? row.verdict : worst),
    read.length < results.length ? "comment" : "approve",
  );
  const triage = mergeSlackReviewTriage(read.map((row) => row.triage));
  const releaseNote = mergeSlackReleaseNotes(read.map((row) => row.releaseNote));
  const status = new Map<number, boolean>();
  for (const row of read) {
    for (const prev of row.previous ?? []) {
      status.set(prev.id, (status.get(prev.id) ?? true) && prev.resolved);
    }
  }
  return {
    verdict,
    summary: results
      .map((row, i) => {
        const label = `Part ${i + 1} of ${results.length}`;
        if (!row) return `${label}: not reviewed, its reply couldn't be read.`;
        const text = slackReviewPartSummary(row.summary);
        return text ? `${label}: ${text}` : "";
      })
      .filter(Boolean)
      .join("\n"),
    comments: read.flatMap((row) => row.comments),
    ...(status.size ? { previous: [...status].map(([id, resolved]) => ({ id, resolved })) } : {}),
    ...(triage ? { triage } : {}),
    ...(releaseNote ? { releaseNote } : {}),
  };
}

/** One part's summary on one line, without a "Part 3 of 4:" the model added itself. */
export function slackReviewPartSummary(summary: string): string {
  return summary
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^part \d+(?: of \d+)?\s*[:.,–—-]\s*/i, "");
}

/**
 * Comment cap for a review in `parts` parts: each part may keep the reviewer's `maxComments`,
 * up to the setting's upper bound, so a large PR's later parts aren't crowded out.
 */
export function slackReviewCommentCap(maxComments: number, parts: number): number {
  if (parts <= 1) return maxComments;
  return Math.max(maxComments, Math.min(maxComments * parts, SLACK_REVIEWER_LIMITS.maxComments[1]));
}
