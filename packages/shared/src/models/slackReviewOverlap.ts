/**
 * Open-PR overlap (`overlapCheck`): clashes between the PR under review and the repo's other open
 * PRs, read from the diffs alone (no model, no clone). Two kinds:
 *
 * - **Same lines.** Both PRs change the same file at the same place (base-side line ranges within
 *   `nearLines`), or the other PR removes or renames a file this PR edits: a likely merge
 *   conflict.
 * - **Contracts.** The other PR adds uses of a symbol, route, event, field or env key this PR
 *   removes or renames (`slackReviewContracts`), or this PR adds uses of one the other PR removes
 *   or renames: both PRs pass CI on their own and the second merge breaks.
 *
 * Pure: listing the open PRs and reading their diffs is in `apps/server/src/slack/reviewerOverlap.ts`.
 */
import { wrapUntrusted } from "../untrusted.js";
import type { PullFile } from "./repo.js";
import {
  slackReviewContractPattern,
  slackReviewContracts,
  slackReviewContractSearchName,
  type SlackReviewContract,
} from "./slackReviewCrossRepo.js";
import { reviewPathMatchesGlob } from "./slackReviewDiff.js";
import { DEFAULT_REVIEW_IGNORE_GLOBS } from "./slackReviewerConfig.js";

/** Another open PR in the same repo, with its diff. */
export interface SlackReviewOpenPr {
  number: number;
  title: string;
  draft?: boolean;
  author?: string;
  files: PullFile[];
}

/** One line of a diff that uses a contract. */
export interface SlackReviewOverlapUse {
  path: string;
  line: number;
  text: string;
}

export type SlackReviewOverlapHit =
  | {
      kind: "lines";
      pr: number;
      draft?: boolean;
      path: string;
      /** Base-side lines this PR changes there. */
      start: number;
      end: number;
    }
  | { kind: "file"; pr: number; draft?: boolean; path: string; change: "removed" | "renamed" }
  | {
      /** The other PR uses (in lines it adds) a contract this PR removes or renames. */
      kind: "theyUse";
      pr: number;
      draft?: boolean;
      contract: SlackReviewContract;
      uses: SlackReviewOverlapUse[];
    }
  | {
      /** This PR uses (in lines it adds) a contract the other PR removes or renames. */
      kind: "weUse";
      pr: number;
      draft?: boolean;
      contract: SlackReviewContract;
      uses: SlackReviewOverlapUse[];
    };

export interface SlackReviewOverlapOptions {
  sameLines: boolean;
  nearLines: number;
  contracts: boolean;
  maxHits: number;
  /** Contracts read per PR (this one and each other one). Default 15. */
  maxContracts?: number;
}

/** Characters of the fenced section (`buildSlackReviewOverlap`). */
export const SLACK_REVIEW_OVERLAP_MAX_CHARS = 3_000;
const USES_PER_HIT = 3;
const USE_TEXT_MAX = 140;

const ignored = (path: string) =>
  DEFAULT_REVIEW_IGNORE_GLOBS.some((glob) => reviewPathMatchesGlob(path, glob));

/**
 * Base-side line ranges a patch changes, merged where they touch: a removed line counts at its
 * own line, an added one at the base line it follows. Context lines don't count.
 */
export function slackReviewChangedBaseRanges(patch: string): Array<{ start: number; end: number }> {
  const ranges: Array<{ start: number; end: number }> = [];
  let oldLine = 0;
  let inHunk = false;
  const mark = (line: number) => {
    const last = ranges.at(-1);
    if (last && line <= last.end + 1) last.end = Math.max(last.end, line);
    else ranges.push({ start: line, end: line });
  };
  for (const raw of patch.split("\n")) {
    const header = /^@@ -(\d+)(?:,\d+)? \+\d+(?:,\d+)? @@/.exec(raw);
    if (header) {
      oldLine = Number(header[1]);
      inHunk = true;
      continue;
    }
    if (!inHunk || raw.startsWith("\\")) continue;
    if (raw.startsWith("-")) {
      mark(Math.max(1, oldLine));
      oldLine++;
    } else if (raw.startsWith("+")) {
      // An added line sits after base line `oldLine - 1` (a replacement: on the removed line).
      mark(Math.max(1, oldLine - 1));
    } else {
      oldLine++;
    }
  }
  return ranges;
}

/** Lines a patch adds, with their head-side line numbers. */
export function slackReviewAddedLines(patch: string): SlackReviewOverlapUse[] {
  const out: SlackReviewOverlapUse[] = [];
  let newLine = 0;
  let inHunk = false;
  for (const raw of patch.split("\n")) {
    const header = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (header) {
      newLine = Number(header[1]);
      inHunk = true;
      continue;
    }
    if (!inHunk || raw.startsWith("\\")) continue;
    if (raw.startsWith("+")) {
      out.push({ path: "", line: newLine, text: raw.slice(1) });
      newLine++;
    } else if (!raw.startsWith("-")) {
      newLine++;
    }
  }
  return out;
}

function addedUses(files: PullFile[], contract: SlackReviewContract): SlackReviewOverlapUse[] {
  let pattern: RegExp;
  try {
    pattern = new RegExp(slackReviewContractPattern(contract));
  } catch {
    return [];
  }
  const out: SlackReviewOverlapUse[] = [];
  for (const file of files) {
    if (!file.patch || ignored(file.path)) continue;
    for (const row of slackReviewAddedLines(file.patch)) {
      if (pattern.test(row.text)) out.push({ ...row, path: file.path });
    }
  }
  return out;
}

/**
 * Stack neighbours to leave out: the PRs this one is stacked on (its base is their head, and so
 * on down) and the PRs stacked on it (their base is its head, and so on up). They are meant to
 * overlap.
 */
export function slackReviewStackNumbers(
  pull: { number: number; headRef: string; baseRef: string },
  open: Array<{ number: number; headRef: string; baseRef: string }>,
): Set<number> {
  const out = new Set<number>();
  const byHead = new Map(open.map((row) => [row.headRef, row]));
  let base = byHead.get(pull.baseRef);
  while (base && !out.has(base.number) && base.number !== pull.number) {
    out.add(base.number);
    base = byHead.get(base.baseRef);
  }
  const heads = [pull.headRef];
  while (heads.length) {
    const head = heads.shift()!;
    for (const row of open) {
      if (row.baseRef === head && row.number !== pull.number && !out.has(row.number)) {
        out.add(row.number);
        heads.push(row.headRef);
      }
    }
  }
  return out;
}

const KIND_ORDER: Record<SlackReviewOverlapHit["kind"], number> = {
  theyUse: 0,
  weUse: 1,
  file: 2,
  lines: 3,
};

/**
 * Clashes between this PR's files and the other open PRs, contract clashes first, then removed or
 * renamed files, then same lines; in the order the PRs are given within a kind; at most `maxHits`.
 */
export function findSlackReviewOverlaps(
  ours: PullFile[],
  others: SlackReviewOpenPr[],
  opts: SlackReviewOverlapOptions,
): SlackReviewOverlapHit[] {
  const hits: SlackReviewOverlapHit[] = [];
  const maxContracts = opts.maxContracts ?? 15;
  const ourContracts = opts.contracts ? slackReviewContracts(ours, { max: maxContracts }) : [];
  const ourRanges = new Map<string, Array<{ start: number; end: number }>>();
  if (opts.sameLines) {
    for (const file of ours) {
      if (!file.patch || ignored(file.path) || file.status === "added") continue;
      ourRanges.set(file.previousPath ?? file.path, slackReviewChangedBaseRanges(file.patch));
    }
  }
  for (const other of others) {
    const draft = other.draft ? { draft: true } : {};
    if (opts.contracts) {
      for (const contract of ourContracts) {
        if (contract.change === "signature") continue;
        const uses = addedUses(other.files, contract);
        if (uses.length) hits.push({ kind: "theyUse", pr: other.number, ...draft, contract, uses });
      }
      for (const contract of slackReviewContracts(other.files, { max: maxContracts })) {
        if (contract.change === "signature") continue;
        const uses = addedUses(ours, contract);
        if (uses.length) hits.push({ kind: "weUse", pr: other.number, ...draft, contract, uses });
      }
    }
    if (opts.sameLines) {
      for (const file of other.files) {
        const basePath = file.previousPath ?? file.path;
        const mine = ourRanges.get(basePath);
        if (!mine) continue;
        if (file.status === "removed" || (file.status === "renamed" && file.previousPath)) {
          hits.push({
            kind: "file",
            pr: other.number,
            ...draft,
            path: basePath,
            change: file.status === "removed" ? "removed" : "renamed",
          });
          continue;
        }
        if (!file.patch) continue;
        const theirs = slackReviewChangedBaseRanges(file.patch);
        const near = mine.filter((range) =>
          theirs.some(
            (row) =>
              row.start <= range.end + opts.nearLines && row.end >= range.start - opts.nearLines,
          ),
        );
        if (near.length) {
          hits.push({
            kind: "lines",
            pr: other.number,
            ...draft,
            path: basePath,
            start: Math.min(...near.map((row) => row.start)),
            end: Math.max(...near.map((row) => row.end)),
          });
        }
      }
    }
  }
  return hits
    .map((hit, index) => ({ hit, index }))
    .sort((a, b) => KIND_ORDER[a.hit.kind] - KIND_ORDER[b.hit.kind] || a.index - b.index)
    .slice(0, Math.max(1, opts.maxHits))
    .map((row) => row.hit);
}

const KIND_LABEL: Record<SlackReviewContract["kind"], string> = {
  symbol: "",
  route: "route ",
  event: "event ",
  "schema-field": "field ",
  "config-key": "env key ",
};

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const lines = (start: number, end: number) => (start === end ? `${start}` : `${start}-${end}`);
const prRef = (hit: SlackReviewOverlapHit) => `#${hit.pr}${hit.draft ? " (draft)" : ""}`;

function changeWord(contract: SlackReviewContract): string {
  return contract.change === "renamed" ? `renames to \`${contract.name}\`` : "removes";
}

function useText(text: string): string {
  const trimmed = text.trim().replace(/\s+/g, " ").replace(/`/g, "'");
  return trimmed.length > USE_TEXT_MAX ? `${trimmed.slice(0, USE_TEXT_MAX - 1)}…` : trimmed;
}

/** One hit as a short sentence, for the reply and the forge review. */
export function describeSlackReviewOverlap(hit: SlackReviewOverlapHit): string {
  const ref = prRef(hit);
  if (hit.kind === "lines") return `${ref} edits \`${hit.path}:${lines(hit.start, hit.end)}\` too`;
  if (hit.kind === "file") return `${ref} ${hit.change} \`${hit.path}\`, which this PR edits`;
  const name = `${KIND_LABEL[hit.contract.kind]}\`${slackReviewContractSearchName(hit.contract)}\``;
  const uses = plural(hit.uses.length, "use");
  if (hit.kind === "theyUse") {
    return `${ref} adds ${uses} of ${name}, which this PR ${changeWord(hit.contract)}`;
  }
  return `this PR adds ${uses} of ${name}, which ${ref} ${changeWord(hit.contract)}`;
}

/**
 * The fenced "Other open PRs" section for the prompt, or "" with no hits. Quotes the other PRs'
 * titles and lines, so it is untrusted data.
 */
export function buildSlackReviewOverlap(
  hits: SlackReviewOverlapHit[],
  opts: { others: SlackReviewOpenPr[]; maxChars?: number },
): string {
  if (!hits.length) return "";
  const maxChars = opts.maxChars ?? SLACK_REVIEW_OVERLAP_MAX_CHARS;
  const titles = new Map(opts.others.map((row) => [row.number, row.title]));
  const out: string[] = [];
  let used = 0;
  let shown = 0;
  for (const hit of hits) {
    const title = titles.get(hit.pr);
    const rows = [`- ${describeSlackReviewOverlap(hit)}${title ? ` ("${useText(title)}")` : ""}`];
    if (hit.kind === "theyUse" || hit.kind === "weUse") {
      for (const use of hit.uses.slice(0, USES_PER_HIT)) {
        rows.push(`  - ${use.path}:${use.line} \`${useText(use.text)}\``);
      }
      if (hit.uses.length > USES_PER_HIT) rows.push(`  - … ${hit.uses.length - USES_PER_HIT} more`);
    }
    const text = rows.join("\n");
    if (used + text.length + 1 > maxChars) break;
    out.push(text);
    used += text.length + 1;
    shown++;
  }
  if (shown < hits.length) out.push(`… ${hits.length - shown} more not shown`);
  return [
    "Other open PRs: these open PRs in the same repo clash with this one. A contract clash (the other PR adds uses of a name this PR removes or renames, or this PR uses a name the other removes) breaks whichever merges second: it is a finding, usually major, in the summary body naming the PR (`#n`), since the other PR's lines can't take inline comments. Same-line edits are likely merge conflicts: mention them in the summary only when the two changes disagree about behaviour, not merely because they touch the same lines.",
    wrapUntrusted({
      kind: "tool-output",
      source: "open-prs",
      text: out.join("\n"),
      maxBytes: maxChars + 400,
    }),
  ].join("\n");
}

/** `{overlaps}`: "\n:warning: Overlaps: #490 edits `a.ts:40-48` too; …" or "" (leading line break). */
export function formatSlackOverlapVar(hits: SlackReviewOverlapHit[], max = 3): string {
  if (!hits.length) return "";
  const shown = hits.slice(0, max).map(describeSlackReviewOverlap);
  const more = hits.length > max ? `; ${hits.length - max} more` : "";
  return `\n:warning: Overlaps with open PRs: ${shown.join("; ")}${more}.`;
}

/** A Markdown section for the forge review body, or "" with no hits. */
export function formatSlackOverlapForge(hits: SlackReviewOverlapHit[]): string {
  if (!hits.length) return "";
  return [
    "**Overlaps with other open PRs**",
    "",
    ...hits.map((hit) => `- ${describeSlackReviewOverlap(hit)}`),
  ].join("\n");
}

/** The usage-line note: `compared with 12 open PRs (2 overlaps)`. Empty when none were read. */
export function slackReviewOverlapUsage(read: number, hits: number): string {
  if (!read) return "";
  return `compared with ${plural(read, "open PR")} (${hits ? plural(hits, "overlap") : "no overlaps"})`;
}
