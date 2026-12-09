/**
 * Release notes (`releaseNotes`, off by default): the model also writes one user-facing changelog
 * line for the PR, or "none" for a change users won't notice. It rides in the same reply as the
 * findings, so it costs a few output tokens and no extra call. Pure helpers: the contract note,
 * the parser, the merge for split PRs, and the Slack and forge renderings.
 */

/** Characters of a release note. */
export const SLACK_REVIEW_RELEASE_NOTE_MAX = 240;

/**
 * Appended to the system prompt when `releaseNotes` is on. Fixed text, so the system prompt stays
 * byte-stable per reviewer.
 */
export const SLACK_REVIEW_RELEASE_NOTE_NOTE = `- Also add to the JSON object "release_note": one sentence for a user-facing changelog, in plain words a user of the product would understand (what they can now do, or what was fixed), past tense or present, no PR number, no file names. Use "none" when users won't notice the change (refactors, tests, CI, internal tooling, docs for contributors). It describes the change, it is not a finding.`;

/** Words that mean "no release note". */
const NONE = /^(none|n\/a|na|no|-|internal( only)?|not user[- ]facing)\.?$/i;

/**
 * The release note of a parsed reply object (`release_note` or `releaseNote`), on one line and
 * capped, or undefined when it is missing, empty or "none".
 */
export function parseSlackReleaseNote(value: Record<string, unknown>): string | undefined {
  const raw = value.release_note ?? value.releaseNote;
  if (typeof raw !== "string") return undefined;
  const text = raw.replace(/\s+/g, " ").trim();
  if (!text || NONE.test(text)) return undefined;
  return text.length > SLACK_REVIEW_RELEASE_NOTE_MAX
    ? `${text.slice(0, SLACK_REVIEW_RELEASE_NOTE_MAX - 1)}…`
    : text;
}

/** The release note of a PR reviewed in parts: the longest part's note (it saw the most). */
export function mergeSlackReleaseNotes(list: Array<string | undefined>): string | undefined {
  return list.reduce<string | undefined>(
    (best, row) => (row && (!best || row.length > best.length) ? row : best),
    undefined,
  );
}

/** `\n:mega: *Release note:* …` for the final Slack reply, or "" (leading line break). */
export function formatSlackReleaseNoteLine(note: string | undefined): string {
  if (!note) return "";
  const safe = note.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return `\n:mega: *Release note:* ${safe}`;
}

/** `**Release note**: …` for the forge review body, or "". No raw HTML and no fences. */
export function formatSlackReleaseNoteForge(note: string | undefined): string {
  if (!note) return "";
  const safe = note.replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/```/g, "'''");
  return `**Release note**: ${safe}`;
}
