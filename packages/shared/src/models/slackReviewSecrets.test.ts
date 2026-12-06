import { describe, expect, it } from "vitest";
import {
  maskSlackSecret,
  redactSlackSecrets,
  scanSlackReviewSecrets,
  slackSecretEntropy,
  slackSecretFindings,
} from "./slackReviewSecrets.js";
import { mergeSlackForcedFindings, settleSlackReview } from "./slackReviewResult.js";
import { slackFindingsToVerify } from "./slackReviewVerify.js";

// Token shapes are built by concatenation so the repo never holds a literal one.
const GH = "gh" + "p_" + "R8x2Lq9ZvT4mWn7KcB3yHs6DfJ1aPe5Gu0Qk";
const AWS = "AK" + "IA" + "Q3XZ7RWB2MNK5TJV";
const SLACK = "xo" + "xb-" + "1234987650-9876501234-Zq8RnX2vLp4KcT7yBm3W";
const STRIPE = "sk" + "_live_" + "51Hq8ZtR2vLpXk9mBc4WnT7y";
const ANTHROPIC = "sk-" + "ant-api03-" + "Zq8RnX2vLp4KcT7yBm3WhD6sFj1aGe5Ru0Pk9oLi8UyTt7Re6Ww5Qq4";
const GOOGLE = "AI" + "za" + "SyD8x2Lq9ZvT4mWn7KcB3yHs6DfJ1aPe5Gu";
const KEY_BLOCK = "-----BEGIN " + "RSA PRIVATE KEY-----";

function added(path: string, lines: string[]) {
  return {
    path,
    status: "modified" as const,
    patch: [`@@ -1,1 +1,${lines.length + 1} @@`, " first", ...lines.map((l) => `+${l}`)].join("\n"),
  };
}

describe("scanSlackReviewSecrets", () => {
  it("finds provider tokens on added lines with their new-file line", () => {
    const hits = scanSlackReviewSecrets([
      added("src/config.ts", [
        `const gh = "${GH}";`,
        `aws_key = ${AWS}`,
        `SLACK=${SLACK}`,
        `stripe: '${STRIPE}'`,
        `ANTHROPIC_API_KEY=${ANTHROPIC}`,
        `maps: "${GOOGLE}"`,
        KEY_BLOCK,
      ]),
    ]);
    expect(hits.map((hit) => [hit.kind, hit.line])).toEqual([
      ["GitHub token", 2],
      ["AWS access key id", 3],
      ["Slack token", 4],
      ["Stripe key", 5],
      ["Anthropic API key", 6],
      ["Google API key", 7],
      ["private key", 8],
    ]);
    expect(hits[0]!.masked).toBe("ghp_… (40 chars)");
    expect(hits[6]!.masked).toBe("a private key block");
  });

  it("finds generic high-entropy assignments but not placeholders, env reads or identifiers", () => {
    const hits = scanSlackReviewSecrets([
      added("src/db.py", [
        'DB_PASSWORD = "Zq8RnX2v!Lp4KcT7yBm3W"',
        'api_key = "your-api-key-here-please"',
        'token = os.environ["GITHUB_TOKEN_VALUE_XX"]',
        'password: "${DB_PASSWORD_FROM_VAULT}"',
        'secret_name = "projects/acme/secrets/db"',
        'tokenizer = "bert_base_uncased_model"',
        `aws = "${"AK" + "IA" + "IOSFODNN7EXAMPLE"}"`,
        `filler = "${"gh" + "p_" + "a".repeat(36)}"`,
      ]),
    ]);
    expect(hits.map((hit) => [hit.kind, hit.line])).toEqual([["hard-coded secret", 2]]);
  });

  it("skips removed lines, removed files, binaries, and generic hits and key blocks in fixtures", () => {
    const hits = scanSlackReviewSecrets([
      {
        path: "src/a.ts",
        status: "modified",
        patch: ["@@ -1,2 +1,1 @@", ` "${GH}"`.replace(" ", "-"), " ok"].join("\n"),
      },
      { ...added("src/gone.ts", [GH]), status: "removed" },
      added("img/logo.png", [GH]),
      added("test/fixtures/keys.pem", [KEY_BLOCK, 'password = "Zq8RnX2v!Lp4KcT7yBm3W"']),
      added("src/__tests__/auth.test.ts", [`const t = "${GH}";`]),
    ]);
    // A provider token in a test still counts: real tokens leak from tests too.
    expect(hits.map((hit) => hit.path)).toEqual(["src/__tests__/auth.test.ts"]);
  });

  it("reads files the review diff leaves out, such as lockfiles", () => {
    const hits = scanSlackReviewSecrets([
      added("package-lock.json", [`"resolved": "https://x:${GH}@npm.example"`]),
    ]);
    expect(hits).toHaveLength(1);
  });
});

describe("secret findings", () => {
  const hits = scanSlackReviewSecrets([added("src/config.ts", [`const gh = "${GH}";`])]);

  it("masks and redacts", () => {
    expect(maskSlackSecret("abcdefghij")).toBe("abcd… (10 chars)");
    expect(redactSlackSecrets(`token ${GH} and ${GH}`, hits)).toBe(
      "token [redacted GitHub token: ghp_… (40 chars)] and [redacted GitHub token: ghp_… (40 chars)]",
    );
    expect(slackSecretEntropy("aaaa")).toBe(0);
    expect(slackSecretEntropy("abcd")).toBe(2);
  });

  it("is a pinned blocker: kept past the floor, filters and cap, not double-checked, dropped only by a dismissal", () => {
    const findings = slackSecretFindings(hits);
    expect(findings[0]).toMatchObject({ severity: "blocker", source: "secret-scan", line: 2 });
    expect(JSON.stringify(findings)).not.toContain(GH);
    const comments = mergeSlackForcedFindings(
      [
        { path: "src/config.ts", line: 2, severity: "minor", category: "security", body: "dup" },
        { path: "src/b.ts", line: 9, severity: "major", body: "other" },
      ],
      findings,
    );
    expect(comments.map((row) => row.body)).not.toContain("dup");
    const settled = settleSlackReview(
      { verdict: "approve", summary: "", comments },
      { commentable: new Map([["src/config.ts", new Set([2])]]) },
      {
        minSeverity: "blocker",
        maxComments: 0,
        skipCategories: ["security"],
        minConfidence: "high",
      },
    );
    expect(settled.findings.map((row) => row.source)).toEqual(["secret-scan"]);
    expect(settled.verdict).toBe("request_changes");
    expect(settled.inline).toHaveLength(1);
    expect(slackFindingsToVerify(settled.findings, "all")).toEqual([]);
    const dismissed = settleSlackReview(
      { verdict: "approve", summary: "", comments: findings },
      { commentable: new Map() },
      { minSeverity: "minor", maxComments: 8 },
      { dismissed: [{ path: "src/config.ts", line: 2, severity: "blocker", body: "x" }] },
    );
    expect(dismissed.findings).toEqual([]);
  });
});
