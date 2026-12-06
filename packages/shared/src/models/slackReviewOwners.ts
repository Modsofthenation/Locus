/**
 * Suggested human reviewers for a Slack PR review (`suggestReviewers`): owners from the repo's
 * `CODEOWNERS` (read from the base branch) of the files the PR changes, then people who changed
 * those files recently (`git log` over the clone). The PR author and bots are left out. Pure
 * helpers: CODEOWNERS parsing and matching (GitHub semantics: the last matching rule wins), the
 * `git log` reader, the ranking and the Slack rendering.
 */

/** Read from the base branch in this order; the first one that exists is used. */
export const SLACK_CODEOWNERS_PATHS: readonly string[] = [
  ".github/CODEOWNERS",
  "CODEOWNERS",
  "docs/CODEOWNERS",
];
/** Bytes of CODEOWNERS read (GitHub ignores files over 3 MB; this is far smaller). */
export const SLACK_CODEOWNERS_MAX = 256 * 1024;
/** Suggested reviewers per review. */
export const SLACK_SUGGESTED_REVIEWERS_MAX = 3;

export const SLACK_SUGGEST_REVIEWERS_MODES = ["off", "names", "mention"] as const;
export type SlackSuggestReviewersMode = (typeof SLACK_SUGGEST_REVIEWERS_MODES)[number];

export interface SlackCodeownersRule {
  pattern: string;
  /** `@user`, `@org/team` or an email, as written. Empty: the matched files have no owner. */
  owners: string[];
  /** 1-based line in the file. */
  line: number;
}

/** CODEOWNERS rules in file order. Comments, blank lines and malformed patterns are skipped. */
export function parseCodeowners(text: string): SlackCodeownersRule[] {
  const rules: SlackCodeownersRule[] = [];
  text
    .slice(0, SLACK_CODEOWNERS_MAX)
    .split(/\r?\n/)
    .forEach((raw, i) => {
      // `#` starts a comment unless escaped; `\#` is a literal `#` at the start of a pattern.
      const body = raw.replace(/(^|\s)#.*$/, "$1").trim();
      if (!body) return;
      const tokens = body.split(/\s+/);
      const pattern = tokens[0]!.replace(/^\\#/, "#");
      // GitHub doesn't support `!` negation or `[ ]` ranges: such a line is ignored.
      if (pattern.startsWith("!") || /[[\]]/.test(pattern)) return;
      const owners = tokens
        .slice(1)
        .filter(
          (row) => /^@[A-Za-z0-9][\w.-]*(?:\/[\w.-]+)?$/.test(row) || /^[^@\s]+@[^@\s]+$/.test(row),
        );
      rules.push({ pattern, owners, line: i + 1 });
    });
  return rules;
}

const patternCache = new Map<string, RegExp>();

/**
 * Whether a CODEOWNERS pattern matches a repo-relative path, as GitHub reads it: a leading `/`
 * or a `/` inside the pattern anchors it to the repo root, otherwise it matches at any depth; a
 * trailing `/` matches a folder's contents; a pattern matches a folder and everything below it,
 * except one ending in `/*`, which matches that folder's direct files only; `*` stays within one
 * folder, `**` crosses folders, `?` is one character.
 */
export function codeownersPatternMatches(pattern: string, path: string): boolean {
  let re = patternCache.get(pattern);
  if (!re) {
    let p = pattern.trim();
    const dirOnly = p.endsWith("/");
    if (dirOnly) p = p.replace(/\/+$/, "");
    const anchored = p.startsWith("/") || p.includes("/");
    p = p.replace(/^\/+/, "");
    const directOnly = p.endsWith("/*");
    let body = "";
    for (let i = 0; i < p.length; i++) {
      const ch = p[i]!;
      if (ch === "*" && p[i + 1] === "*") {
        if (p[i + 2] === "/") {
          body += "(?:.*/)?";
          i += 2;
        } else {
          body += ".*";
          i += 1;
        }
      } else if (ch === "*") body += "[^/]*";
      else if (ch === "?") body += "[^/]";
      else body += ch.replace(/[.+^${}()|\\]/g, "\\$&");
    }
    const tail = directOnly ? "" : dirOnly ? "/.*" : "(?:/.*)?";
    re = new RegExp(`^${anchored ? "" : "(?:.*/)?"}${body}${tail}$`);
    if (patternCache.size > 500) patternCache.clear();
    patternCache.set(pattern, re);
  }
  return re.test(path.replace(/^\.?\//, ""));
}

/** The rule that decides a path's owners: the last one that matches, or undefined. */
export function codeownersRuleFor(
  rules: SlackCodeownersRule[],
  path: string,
): SlackCodeownersRule | undefined {
  for (let i = rules.length - 1; i >= 0; i--) {
    if (codeownersPatternMatches(rules[i]!.pattern, path)) return rules[i];
  }
  return undefined;
}

/** One commit from `git log`: who wrote it and which files it changed. */
export interface SlackHistoryCommit {
  name: string;
  email: string;
  /** ISO date, newest first in the log. */
  at?: string;
  paths: string[];
}

/** The format `parseSlackReviewHistory` reads: `git log --format=<this> --name-only`. */
export const SLACK_REVIEW_HISTORY_FORMAT = "%x1e%an%x1f%ae%x1f%aI";

/** Commits from `git log --format=SLACK_REVIEW_HISTORY_FORMAT --name-only`, newest first. */
export function parseSlackReviewHistory(text: string): SlackHistoryCommit[] {
  const out: SlackHistoryCommit[] = [];
  for (const chunk of text.split("\x1e")) {
    if (!chunk.trim()) continue;
    const [head = "", ...rest] = chunk.split("\n");
    const [name = "", email = "", at = ""] = head.split("\x1f");
    if (!name.trim() && !email.trim()) continue;
    out.push({
      name: name.trim(),
      email: email.trim(),
      ...(at.trim() ? { at: at.trim() } : {}),
      paths: rest.map((row) => row.trim()).filter(Boolean),
    });
  }
  return out;
}

/** The forge login in a GitHub no-reply email (`123+alice@users.noreply.github.com`), or undefined. */
export function slackLoginFromEmail(email: string): string | undefined {
  const match = /^(?:\d+\+)?([A-Za-z0-9][A-Za-z0-9-]*)@users\.noreply\.github\.com$/i.exec(
    email.trim(),
  );
  return match?.[1];
}

/** A bot or automation account: `name[bot]`, `-bot`, dependabot, renovate, github-actions… */
export function isSlackReviewBot(name: string, email = ""): boolean {
  const text = `${name} ${email}`.toLowerCase();
  return (
    /\[bot\]|(?:^|[\s-])bot(?:$|[\s@])|-bot\b/.test(text) ||
    /\b(?:dependabot|renovate|github-actions|gitlab-ci|semantic-release|snyk|greenkeeper|mergify|locus)\b/.test(
      text,
    ) ||
    /\bnoreply@github\.com\b/.test(text)
  );
}

export interface SlackSuggestedReviewer {
  /** Shown name: the forge login (`alice`), a team (`acme/core`), or a commit author's name. */
  name: string;
  /** Forge login when known, lower case. */
  login?: string;
  /** Slack member id, from `authorSlackIds`. */
  slackId?: string;
  /** Why: "owns `src/auth/**`", "last changed `retry.ts`". */
  reason: string;
}

function baseName(path: string): string {
  return path.split("/").pop() || path;
}

/**
 * Up to `max` people to ask for a human review. CODEOWNERS owners of the changed files come
 * first (most files owned first), then recent authors of those files from the history (most
 * changed files first, then most recent). The PR author (by login or name, any case), bots and
 * emails that map to no login are handled so nobody shows twice. Logins map to Slack member ids
 * through `authorSlackIds`.
 */
export function suggestSlackReviewers(input: {
  changedPaths: string[];
  codeowners?: SlackCodeownersRule[];
  history?: SlackHistoryCommit[];
  prAuthor?: string;
  authorSlackIds?: Record<string, string>;
  /** Logins never suggested, besides the author (the reviewer's own forge account). */
  exclude?: string[];
  max?: number;
}): SlackSuggestedReviewer[] {
  const max = input.max ?? SLACK_SUGGESTED_REVIEWERS_MAX;
  const author = input.prAuthor?.trim().toLowerCase();
  const excluded = new Set([
    ...(author ? [author] : []),
    ...(input.exclude ?? []).map((row) => row.toLowerCase()),
  ]);
  const slackIds = input.authorSlackIds ?? {};
  const out: SlackSuggestedReviewer[] = [];
  const seen = new Set<string>();
  const add = (row: SlackSuggestedReviewer, keys: string[]) => {
    if (keys.some((key) => seen.has(key))) return;
    for (const key of keys) seen.add(key);
    out.push(row);
  };

  // CODEOWNERS: owners of the most changed files first; ties keep file order.
  if (input.codeowners?.length) {
    const owned = new Map<string, { count: number; pattern: string; first: number }>();
    input.changedPaths.forEach((path, i) => {
      const rule = codeownersRuleFor(input.codeowners!, path);
      for (const owner of rule?.owners ?? []) {
        const row = owned.get(owner) ?? { count: 0, pattern: rule!.pattern, first: i };
        row.count++;
        owned.set(owner, row);
      }
    });
    const ranked = [...owned.entries()].sort(
      ([, a], [, b]) => b.count - a.count || a.first - b.first,
    );
    for (const [owner, row] of ranked) {
      const isEmail = !owner.startsWith("@");
      const handle = owner.replace(/^@/, "");
      const login = isEmail ? slackLoginFromEmail(owner)?.toLowerCase() : handle.toLowerCase();
      const team = !isEmail && handle.includes("/");
      if (login && excluded.has(login)) continue;
      if (isSlackReviewBot(handle)) continue;
      const slackId = login && !team ? slackIds[login] : undefined;
      add(
        {
          name: isEmail ? (login ?? owner) : handle,
          ...(login && !team ? { login } : {}),
          ...(slackId ? { slackId } : {}),
          reason: `owns \`${row.pattern.replace(/`/g, "'")}\``,
        },
        [login ?? owner.toLowerCase()],
      );
    }
  }

  // History: people who changed these files, most files first, then most recent.
  if (input.history?.length && out.length < max) {
    const changed = new Set(input.changedPaths);
    const people = new Map<
      string,
      { name: string; login?: string; files: Set<string>; last: string; order: number }
    >();
    input.history.forEach((commit, order) => {
      if (isSlackReviewBot(commit.name, commit.email)) return;
      const login = slackLoginFromEmail(commit.email)?.toLowerCase();
      const name = commit.name || commit.email;
      if (login && excluded.has(login)) return;
      if (excluded.has(name.toLowerCase())) return;
      const touched = commit.paths.filter((path) => changed.has(path));
      if (!touched.length) return;
      const key = login ?? (commit.email.toLowerCase() || name.toLowerCase());
      const row = people.get(key) ?? {
        name,
        ...(login ? { login } : {}),
        files: new Set<string>(),
        last: touched[0]!,
        order,
      };
      for (const path of touched) row.files.add(path);
      people.set(key, row);
    });
    const ranked = [...people.values()].sort(
      (a, b) => b.files.size - a.files.size || a.order - b.order,
    );
    for (const row of ranked) {
      const slackId = row.login ? slackIds[row.login] : undefined;
      add(
        {
          name: row.login ?? row.name,
          ...(row.login ? { login: row.login } : {}),
          ...(slackId ? { slackId } : {}),
          reason:
            row.files.size > 1
              ? `changed ${row.files.size} of these files recently`
              : `last changed \`${baseName(row.last).replace(/`/g, "'")}\``,
        },
        [row.login ?? row.name.toLowerCase(), row.name.toLowerCase()],
      );
    }
  }
  return out.slice(0, max);
}

function slackSafe(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * `{reviewers}`: "\n:busts_in_silhouette: Suggested reviewers: alice (owns `src/auth/**`), …"
 * or "" (off, or nobody). `mention` renders people mapped in `authorSlackIds` as Slack mentions;
 * `names` never pings anyone.
 */
export function formatSlackSuggestedReviewers(
  rows: SlackSuggestedReviewer[] | undefined,
  mode: SlackSuggestReviewersMode,
): string {
  if (mode === "off" || !rows?.length) return "";
  const items = rows.map((row) => {
    const who = mode === "mention" && row.slackId ? `<@${row.slackId}>` : slackSafe(row.name);
    return `${who} (${slackSafe(row.reason)})`;
  });
  return `\n:busts_in_silhouette: Suggested reviewers: ${items.join(", ")}`;
}
