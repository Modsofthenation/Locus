import { describe, expect, it } from "vitest";
import { formatSlackReviewBody, splitSlackReviewBody } from "./slackReviewFormat.js";
import { isLocusReviewComment } from "./slackReviewPrompt.js";

const finding = (id: number, body: string) => ({
  id,
  path: `src/f${id}.ts`,
  line: 1,
  severity: "major" as const,
  body,
});

describe("splitSlackReviewBody", () => {
  it("leaves a body that fits alone", () => {
    expect(splitSlackReviewBody("short", 1_000)).toEqual(["short"]);
  });

  it("breaks between findings and numbers the pieces", () => {
    const general = Array.from({ length: 30 }, (_, i) =>
      finding(i + 1, `start-${i} ${"word ".repeat(20)}\n\nsecond paragraph end-${i}`),
    );
    const body = formatSlackReviewBody({
      summary: "Sum.",
      general,
      footer: "Automated review by Locus (m)",
    });
    const pieces = splitSlackReviewBody(body, 1_000);
    expect(pieces.length).toBeGreaterThan(2);
    for (const piece of pieces) {
      expect(piece.length).toBeLessThanOrEqual(1_000);
      // Every piece is known as Locus's own, or the next review reads it as someone's comment.
      expect(isLocusReviewComment(piece)).toBe(true);
    }
    for (let i = 0; i < 30; i++) {
      const holds = pieces.filter((piece) => piece.includes(`start-${i} `));
      expect(holds).toHaveLength(1);
      expect(holds[0]).toMatch(new RegExp(`end-${i}(?:\\n|$)`));
    }
    expect(pieces[1]).toContain(`**Locus review: continued (2 of ${pieces.length})**`);
    expect(pieces.at(-1)).toContain("Automated review by Locus");
  });

  it("closes and reopens a code block it has to cut", () => {
    const code = Array.from({ length: 100 }, (_, i) => `  code line ${i}`).join("\n");
    const pieces = splitSlackReviewBody(`- **#1** x\n  \`\`\`ts\n${code}\n  \`\`\`\n\nafter`, 600);
    expect(pieces.length).toBeGreaterThan(2);
    for (const piece of pieces) {
      expect(piece.length).toBeLessThanOrEqual(600);
      expect((piece.match(/```/g) ?? []).length % 2).toBe(0);
    }
    expect(pieces[1]).toContain("  ```ts\n");
    for (let i = 0; i < 100; i++)
      expect(pieces.join("\n").match(new RegExp(`code line ${i}\\n`, "g"))).toHaveLength(1);
  });

  it("cuts a single line over the limit without losing text or splitting an emoji", () => {
    const line = "🧩".repeat(1_000);
    const pieces = splitSlackReviewBody(line, 500);
    for (const piece of pieces) expect(piece.length).toBeLessThanOrEqual(500);
    expect(pieces.join("").match(/🧩/gu)).toHaveLength(1_000);
  });
});
