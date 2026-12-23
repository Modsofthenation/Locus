import { describe, expect, it } from "vitest";
import { slackAccuracyWatchSignature } from "./slackReviewAccuracyWatch.js";
import {
  buildSlackReviewAnswerPersona,
  buildSlackReviewPersona,
  parseSlackReviewer,
  SLACK_REVIEW_PERSONA_INFO,
  SLACK_REVIEW_PERSONAS,
  slackReviewPersonaFor,
} from "./slackReviewer.js";

const reviewer = (raw: Record<string, unknown> = {}) =>
  parseSlackReviewer({ id: "r1", channelId: "C1", ...raw })!;

describe("Slack reviewer personas", () => {
  it("defaults to none and drops what it doesn't know", () => {
    expect(reviewer()).toMatchObject({ persona: "none", authorPersonas: {} });
    expect(reviewer({ persona: "clown", authorPersonas: ["pirate"] })).toMatchObject({
      persona: "none",
      authorPersonas: {},
    });
    expect(
      reviewer({
        authorPersonas: { "@Alice": "pirate", bob: "none", carol: "clown", "not a login": "bard" },
      }).authorPersonas,
    ).toEqual({ alice: "pirate", bob: "none" });
  });

  it("uses the author's persona over the reviewer's, none included", () => {
    const row = reviewer({
      persona: "grumpy-staff",
      authorPersonas: { alice: "pirate", bob: "none" },
    });
    expect(slackReviewPersonaFor(row, "Alice")).toBe("pirate");
    expect(slackReviewPersonaFor(row, "bob")).toBe("none");
    expect(slackReviewPersonaFor(row, "carol")).toBe("grumpy-staff");
    expect(slackReviewPersonaFor(row, "constructor")).toBe("grumpy-staff");
    expect(slackReviewPersonaFor(row, undefined)).toBe("grumpy-staff");
  });

  it("sends nothing for none and the voice for every other persona", () => {
    expect(buildSlackReviewPersona("none")).toBe("");
    expect(buildSlackReviewAnswerPersona("none")).toBe("");
    for (const persona of SLACK_REVIEW_PERSONAS.filter((row) => row !== "none")) {
      const { voice } = SLACK_REVIEW_PERSONA_INFO[persona];
      expect(buildSlackReviewPersona(persona)).toContain(voice);
      expect(buildSlackReviewPersona(persona)).toContain("single JSON object");
      expect(buildSlackReviewAnswerPersona(persona)).toContain(voice);
      expect(buildSlackReviewAnswerPersona(persona)).not.toContain("JSON");
    }
  });

  it("changes the accuracy-watch signature only once a persona is set", () => {
    const { persona: _p, authorPersonas: _a, ...before } = reviewer();
    const plain = slackAccuracyWatchSignature(before);
    expect(slackAccuracyWatchSignature(reviewer())).toBe(plain);
    expect(slackAccuracyWatchSignature(reviewer({ persona: "bard" }))).not.toBe(plain);
  });
});
