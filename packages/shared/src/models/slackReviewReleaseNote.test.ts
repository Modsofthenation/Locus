import { describe, expect, it } from "vitest";
import {
  formatSlackReleaseNoteForge,
  formatSlackReleaseNoteLine,
  mergeSlackReleaseNotes,
  parseSlackReleaseNote,
  SLACK_REVIEW_RELEASE_NOTE_MAX,
} from "./slackReviewReleaseNote.js";
import { buildSlackReviewSystem } from "./slackReviewPrompt.js";
import { parseSlackReviewResult } from "./slackReviewResult.js";
import { mergeSlackReviewResults } from "./slackReviewDiff.js";

describe("parseSlackReleaseNote", () => {
  it("keeps one line, either spelling, and caps it", () => {
    expect(parseSlackReleaseNote({ release_note: "  You can now\n export  CSVs. " })).toBe(
      "You can now export CSVs.",
    );
    expect(parseSlackReleaseNote({ releaseNote: "Fixed login loops." })).toBe("Fixed login loops.");
    const long = parseSlackReleaseNote({ release_note: "x".repeat(500) })!;
    expect(long).toHaveLength(SLACK_REVIEW_RELEASE_NOTE_MAX);
    expect(long.endsWith("…")).toBe(true);
  });

  it('drops "none" and its cousins, empty text and non-strings', () => {
    for (const value of ["none", "None.", "N/A", "internal only", "", "  ", 3, null]) {
      expect(parseSlackReleaseNote({ release_note: value })).toBeUndefined();
    }
  });
});

describe("release note in the reply", () => {
  it("parses from the model's JSON and merges split PRs by the longest note", () => {
    const one = parseSlackReviewResult(
      JSON.stringify({ verdict: "approve", summary: "ok", comments: [], release_note: "Faster." }),
    );
    expect(one.releaseNote).toBe("Faster.");
    const two = parseSlackReviewResult(
      JSON.stringify({ verdict: "comment", summary: "s", comments: [], release_note: "none" }),
    );
    expect(two.releaseNote).toBeUndefined();
    expect(mergeSlackReviewResults([one, two]).releaseNote).toBe("Faster.");
    expect(mergeSlackReleaseNotes([undefined, "a", "abc", "ab"])).toBe("abc");
  });

  it("asks for it only when on", () => {
    const base = { prompt: "", maxComments: 5 };
    expect(buildSlackReviewSystem({ ...base, releaseNotes: true })).toContain('"release_note"');
    expect(buildSlackReviewSystem(base)).not.toContain('"release_note"');
  });

  it("renders safely for Slack and the forge", () => {
    expect(formatSlackReleaseNoteLine("Use <b> & go")).toBe(
      "\n:mega: *Release note:* Use &lt;b&gt; &amp; go",
    );
    expect(formatSlackReleaseNoteLine(undefined)).toBe("");
    expect(formatSlackReleaseNoteForge("Use <b> ```x```")).toBe(
      "**Release note**: Use &lt;b&gt; '''x'''",
    );
    expect(formatSlackReleaseNoteForge(undefined)).toBe("");
  });
});
