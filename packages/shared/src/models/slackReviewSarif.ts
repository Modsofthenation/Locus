/**
 * Slack PR reviewer findings as SARIF 2.1.0, the format code-scanning tools read. Two uses:
 *
 * - `GET /api/slack/reviewers/:id/sarif` downloads the open findings (one PR, or every PR reviewed
 *   recently) for any SARIF viewer or CI step.
 * - `codeScanning` uploads each finished review's open findings to GitHub code scanning, where
 *   they stay listed on the PR and the Security tab after the Slack thread scrolls away. Each
 *   upload replaces the last for that PR, so fixed and dismissed findings close as alerts.
 *
 * Pure helpers; the server reads state and uploads.
 */
import type { SlackPriorFinding } from "./slackReviewPrompt.js";
import type { SlackReviewSeverity } from "./slackReviewer.js";

export const SLACK_SARIF_TOOL = "Locus PR reviewer";
export const SLACK_SARIF_INFO_URI =
  "https://github.com/Modsofthenation/Locus/blob/main/docs/slack-pr-reviewer/setup.md#code-scanning";
/** The SARIF `automationDetails.id` prefix; GitHub groups uploads per category by it. */
export const SLACK_SARIF_CATEGORY = "locus-pr-reviewer";

export type SarifLevel = "error" | "warning" | "note";

const LEVEL: Record<SlackReviewSeverity, SarifLevel> = {
  blocker: "error",
  major: "error",
  minor: "warning",
  nit: "note",
};

/** GitHub code scanning's 0–10 `security-severity`, which sorts alerts. */
const SECURITY_SEVERITY: Record<SlackReviewSeverity, string> = {
  blocker: "9.0",
  major: "7.0",
  minor: "4.0",
  nit: "1.0",
};

export interface SlackSarifFinding {
  /** `acme/api#12`. */
  pr: string;
  prUrl: string;
  /** 1-based number in the review, as people refer to it in Slack (`#2`). */
  id: number;
  finding: SlackPriorFinding;
}

/** FNV-1a as 8 hex digits: a stable fingerprint without a crypto dependency. */
function fnv(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/**
 * Same finding across reviews → same fingerprint, so a re-review doesn't open a new alert: the
 * path, the anchored code line when known (it survives edits above it), and the start of the body.
 */
export function slackSarifFingerprint(finding: SlackPriorFinding): string {
  const where = finding.anchor ?? String(finding.line);
  const what = finding.body.replace(/\s+/g, " ").trim().slice(0, 80).toLowerCase();
  return `${fnv(`${finding.path}|${where}`)}${fnv(`${finding.category ?? ""}|${what}`)}`;
}

function ruleId(finding: SlackPriorFinding): string {
  return `locus/${finding.category ?? "general"}`;
}

/** One SARIF log with one run holding every finding given. */
export function buildSlackReviewSarif(input: {
  findings: SlackSarifFinding[];
  /** Locus version, for `tool.driver.version`. */
  version?: string;
  /** Narrows `automationDetails.id` (GitHub keeps the latest upload per category and ref). */
  category?: string;
}): Record<string, unknown> {
  const rules = new Map<string, Record<string, unknown>>();
  const results = input.findings.map(({ pr, prUrl, id, finding }) => {
    const rule = ruleId(finding);
    if (!rules.has(rule)) {
      const name = finding.category ?? "general";
      rules.set(rule, {
        id: rule,
        name: name.replace(/(^|-)(\w)/g, (_m, _d, c: string) => c.toUpperCase()),
        shortDescription: { text: `PR review: ${name}` },
        helpUri: SLACK_SARIF_INFO_URI,
        properties: { tags: ["pr-review", name] },
      });
    }
    const start =
      finding.startLine && finding.startLine < finding.line ? finding.startLine : undefined;
    return {
      ruleId: rule,
      level: LEVEL[finding.severity],
      message: { text: finding.body },
      locations: [
        {
          physicalLocation: {
            artifactLocation: { uri: finding.path.replace(/^\/+/, "") },
            region: start
              ? { startLine: start, endLine: finding.line }
              : { startLine: Math.max(1, finding.line) },
          },
        },
      ],
      partialFingerprints: { "locusFinding/v1": slackSarifFingerprint(finding) },
      properties: {
        severity: finding.severity,
        "security-severity": SECURITY_SEVERITY[finding.severity],
        ...(finding.confidence ? { confidence: finding.confidence } : {}),
        pr,
        prUrl,
        finding: id,
      },
    };
  });
  return {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: SLACK_SARIF_TOOL,
            informationUri: SLACK_SARIF_INFO_URI,
            ...(input.version ? { version: input.version } : {}),
            rules: [...rules.values()],
          },
        },
        automationDetails: {
          id: `${SLACK_SARIF_CATEGORY}/${input.category ? `${input.category}/` : ""}`,
        },
        results,
      },
    ],
  };
}
