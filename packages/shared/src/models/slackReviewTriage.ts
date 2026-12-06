/**
 * Triage for a Slack PR review (`triage`, on by default): besides its findings the model returns
 * how risky the change is (`risk`), a short walkthrough of what changed (`walkthrough`) and a few
 * concrete checks (`test_plan`). All three are optional in the reply, so a model that leaves them
 * out, or a reply saved before they existed, still parses. Pure helpers: the contract note, the
 * parser, the merge for split PRs, and the Slack and forge renderings.
 */

export const SLACK_REVIEW_RISKS = ["low", "medium", "high"] as const;
export type SlackReviewRisk = (typeof SLACK_REVIEW_RISKS)[number];

/** Walkthrough rows kept per review. */
export const SLACK_REVIEW_WALKTHROUGH_MAX = 8;
/** Test plan items kept per review. */
export const SLACK_REVIEW_TEST_PLAN_MAX = 5;
/** Characters of the risk reason, one walkthrough note, or one test plan item. */
export const SLACK_REVIEW_TRIAGE_LINE_MAX = 200;

export interface SlackReviewTriage {
  risk?: { level: SlackReviewRisk; reason?: string };
  /** One line per file or area that matters, most important first. */
  walkthrough?: Array<{ path: string; note: string }>;
  /** Concrete manual or automated checks. */
  testPlan?: string[];
}

/**
 * Appended to the system prompt when `triage` is on. It is fixed text, so the system prompt stays
 * byte-stable per reviewer.
 */
export const SLACK_REVIEW_TRIAGE_NOTE = `- Also add to the JSON object: "risk": {"level":"low"|"medium"|"high","reason":"<one line: why>"} for how likely this change is to break something or need a careful human look (size, auth, data, concurrency, public contracts); "walkthrough": [{"path":"<file or area>","note":"<one line: what changed there>"}] for at most ${SLACK_REVIEW_WALKTHROUGH_MAX} files or areas that matter, most important first; and "test_plan": ["<one concrete check>"] with at most ${SLACK_REVIEW_TEST_PLAN_MAX} manual or automated checks a reviewer could run to gain confidence. Keep each line short. They describe the change, they are not findings.`;

function line(value: unknown, max = SLACK_REVIEW_TRIAGE_LINE_MAX): string {
  if (typeof value !== "string") return "";
  const text = value.replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function riskLevel(value: unknown): SlackReviewRisk | undefined {
  const text = typeof value === "string" ? value.trim().toLowerCase() : "";
  return (SLACK_REVIEW_RISKS as readonly string[]).includes(text)
    ? (text as SlackReviewRisk)
    : undefined;
}

/**
 * The triage fields of a parsed reply object, or undefined when it has none. Lenient: `risk` may
 * be an object or a bare level (with `risk_reason`), walkthrough rows may be strings
 * ("path: note"), and `test_plan` / `testPlan` may be a list or one string.
 */
export function parseSlackReviewTriage(
  value: Record<string, unknown>,
): SlackReviewTriage | undefined {
  const out: SlackReviewTriage = {};
  const rawRisk = value.risk;
  if (rawRisk && typeof rawRisk === "object" && !Array.isArray(rawRisk)) {
    const row = rawRisk as Record<string, unknown>;
    const level = riskLevel(row.level ?? row.risk);
    const reason = line(row.reason);
    if (level) out.risk = { level, ...(reason ? { reason } : {}) };
  } else {
    const level = riskLevel(rawRisk);
    const reason = line(value.risk_reason ?? value.riskReason);
    if (level) out.risk = { level, ...(reason ? { reason } : {}) };
  }
  if (Array.isArray(value.walkthrough)) {
    const rows: Array<{ path: string; note: string }> = [];
    for (const row of value.walkthrough) {
      let path = "";
      let note = "";
      if (typeof row === "string") {
        const at = row.indexOf(": ");
        if (at > 0) {
          path = line(row.slice(0, at), 160);
          note = line(row.slice(at + 2));
        } else note = line(row);
      } else if (row && typeof row === "object") {
        const item = row as Record<string, unknown>;
        path = line(item.path ?? item.area ?? item.file, 160);
        note = line(item.note ?? item.summary ?? item.text);
      }
      if (!note) continue;
      rows.push({ path, note });
      if (rows.length >= SLACK_REVIEW_WALKTHROUGH_MAX) break;
    }
    if (rows.length) out.walkthrough = rows;
  }
  const rawPlan = value.test_plan ?? value.testPlan;
  const plan = (Array.isArray(rawPlan) ? rawPlan : typeof rawPlan === "string" ? [rawPlan] : [])
    .map((row) => line(row))
    .filter(Boolean)
    .slice(0, SLACK_REVIEW_TEST_PLAN_MAX);
  if (plan.length) out.testPlan = plan;
  return out.risk || out.walkthrough || out.testPlan ? out : undefined;
}

const RISK_RANK: Record<SlackReviewRisk, number> = { low: 0, medium: 1, high: 2 };

/**
 * Triage of a PR reviewed in parts: the highest risk (with its reason), the walkthrough rows of
 * every part, and the test plan items, each capped and once each.
 */
export function mergeSlackReviewTriage(
  list: Array<SlackReviewTriage | undefined>,
): SlackReviewTriage | undefined {
  const rows = list.filter((row): row is SlackReviewTriage => Boolean(row));
  if (rows.length <= 1) return rows[0];
  let risk: SlackReviewTriage["risk"];
  for (const row of rows) {
    if (row.risk && (!risk || RISK_RANK[row.risk.level] > RISK_RANK[risk.level])) risk = row.risk;
  }
  const walkthrough = rows
    .flatMap((row) => row.walkthrough ?? [])
    .slice(0, SLACK_REVIEW_WALKTHROUGH_MAX);
  const testPlan = [...new Set(rows.flatMap((row) => row.testPlan ?? []))].slice(
    0,
    SLACK_REVIEW_TEST_PLAN_MAX,
  );
  return {
    ...(risk ? { risk } : {}),
    ...(walkthrough.length ? { walkthrough } : {}),
    ...(testPlan.length ? { testPlan } : {}),
  };
}

/** Model text in Slack mrkdwn: `<`, `>` and `&` escaped so it can't form links or mentions. */
function slackSafe(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function codeSpan(text: string): string {
  return `\`${text.replace(/`/g, "'")}\``;
}

const RISK_EMOJI: Record<SlackReviewRisk, string> = {
  low: ":large_green_circle:",
  medium: ":large_yellow_circle:",
  high: ":red_circle:",
};

/** `{risk}`: "\n:red_circle: *Risk: high*: touches token refresh." or "" (leading line break). */
export function formatSlackRiskVar(triage: SlackReviewTriage | undefined): string {
  const risk = triage?.risk;
  if (!risk) return "";
  return `\n${RISK_EMOJI[risk.level]} *Risk: ${risk.level}*${risk.reason ? `: ${slackSafe(risk.reason)}` : ""}`;
}

/** `{walkthrough}`: "\n*Walkthrough*\n• `src/a.ts`: what changed" or "". */
export function formatSlackWalkthroughVar(triage: SlackReviewTriage | undefined): string {
  const rows = triage?.walkthrough ?? [];
  if (!rows.length) return "";
  return `\n*Walkthrough*\n${rows
    .map((row) => `• ${row.path ? `${codeSpan(row.path)}: ` : ""}${slackSafe(row.note)}`)
    .join("\n")}`;
}

/** `{testPlan}`: "\n*Test plan*\n• check one" or "". */
export function formatSlackTestPlanVar(triage: SlackReviewTriage | undefined): string {
  const rows = triage?.testPlan ?? [];
  if (!rows.length) return "";
  return `\n*Test plan*\n${rows.map((row) => `• ${slackSafe(row)}`).join("\n")}`;
}

/**
 * The follow-up reply `triageDetail` posts after the final reply: walkthrough and test plan, or
 * "" when there is neither.
 */
export function formatSlackTriageDetail(triage: SlackReviewTriage | undefined): string {
  const text = `${formatSlackWalkthroughVar(triage)}${formatSlackTestPlanVar(triage)}`.trim();
  return text ? `:clipboard: ${text}` : "";
}

/** Text for a Markdown forge body: no raw HTML from the model, and no fences. */
function markdownSafe(text: string): string {
  return text.replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/```/g, "'''");
}

/**
 * The triage section of the forge review body, or "". `details`: the risk line, then the
 * walkthrough and test plan in a collapsed `<details>` block (GitHub, GitLab). `plain`: the same
 * as plain Markdown sections, for forges that print HTML as text.
 */
export function formatSlackTriageForge(
  triage: SlackReviewTriage | undefined,
  style: "details" | "plain",
): string {
  if (!triage) return "";
  const risk = triage.risk
    ? `**Risk: ${triage.risk.level}**${triage.risk.reason ? `: ${markdownSafe(triage.risk.reason)}` : ""}`
    : "";
  const walk = (triage.walkthrough ?? []).map(
    (row) => `- ${row.path ? `\`${row.path.replace(/`/g, "'")}\`: ` : ""}${markdownSafe(row.note)}`,
  );
  const plan = (triage.testPlan ?? []).map((row) => `- [ ] ${markdownSafe(row)}`);
  const sections = [
    walk.length ? `**Walkthrough**\n\n${walk.join("\n")}` : "",
    plan.length ? `**Test plan**\n\n${plan.join("\n")}` : "",
  ].filter(Boolean);
  if (!sections.length) return risk;
  if (style === "plain") return [risk, ...sections].filter(Boolean).join("\n\n");
  const label =
    walk.length && plan.length
      ? "Walkthrough and test plan"
      : walk.length
        ? "Walkthrough"
        : "Test plan";
  return [risk, `<details>\n<summary>${label}</summary>\n\n${sections.join("\n\n")}\n\n</details>`]
    .filter(Boolean)
    .join("\n\n");
}
