/**
 * Accessibility scan (`visualCheck.accessibility`): after the visual check screenshots a page, run
 * axe-core in it and keep the violations. The pure parts (impact floor, base vs head diff, findings,
 * Slack line) are `packages/shared/src/models/slackReviewAccessibility.ts`. Never fails a review:
 * a page axe can't scan is counted and noted.
 */
import {
  selectSlackA11yFindings,
  type SlackA11yPageScan,
  type SlackAxeViolation,
  type SlackReviewAccessibilityCheck,
  type SlackReviewComment,
  type SlackReviewA11yRecord,
} from "@locus/shared";
import type { SlackReviewTraceRecorder } from "./reviewTrace.js";
import { errorText } from "./reviewerHelpers.js";

/** One axe run (inject and analyse) on one page. */
export const AXE_PAGE_TIMEOUT_MS = 10_000;
/** Violations, and elements per violation, kept from one page. */
const MAX_VIOLATIONS = 40;
const MAX_NODES = 15;

/** The part of a Playwright page the scan uses. Tests pass a fake. */
export interface A11yPage {
  evaluate<R, A>(fn: string | ((arg: A) => R | Promise<R>), arg?: A): Promise<R>;
}

let axeSource: Promise<string> | undefined;

/** axe-core's browser bundle, loaded once. */
export function loadAxeSource(): Promise<string> {
  axeSource ??= import("axe-core").then((mod) => {
    const source = (mod as { source?: string; default?: { source?: string } }).source;
    return source ?? (mod as { default?: { source?: string } }).default?.source ?? "";
  });
  return axeSource;
}

/** Runs in the page: axe on the document, trimmed to what the review needs. */
async function axeInPage(arg: {
  disable: string[];
  maxViolations: number;
  maxNodes: number;
}): Promise<SlackAxeViolation[]> {
  type AxeNode = { target: unknown[]; html?: string; failureSummary?: string; impact?: string };
  type AxeResult = {
    id: string;
    impact?: string;
    help: string;
    helpUrl?: string;
    tags?: string[];
    nodes: AxeNode[];
  };
  const axe = (
    globalThis as unknown as {
      axe?: {
        getRules(): Array<{ ruleId: string }>;
        run(
          context: unknown,
          options: Record<string, unknown>,
        ): Promise<{ violations: AxeResult[] }>;
      };
      document: unknown;
    }
  ).axe;
  if (!axe) throw new Error("axe-core did not load");
  const known = new Set(axe.getRules().map((rule) => rule.ruleId));
  const rules: Record<string, { enabled: boolean }> = {};
  for (const id of arg.disable) if (known.has(id)) rules[id] = { enabled: false };
  const result = await axe.run((globalThis as unknown as { document: unknown }).document, {
    resultTypes: ["violations"],
    rules,
  });
  return result.violations.slice(0, arg.maxViolations).map((row) => ({
    id: row.id,
    impact: row.impact ?? null,
    help: row.help,
    helpUrl: row.helpUrl ?? "",
    tags: row.tags ?? [],
    nodes: row.nodes.slice(0, arg.maxNodes).map((node) => ({
      target: node.target,
      html: (node.html ?? "").slice(0, 300),
      failureSummary: (node.failureSummary ?? "").slice(0, 500),
      impact: node.impact ?? null,
    })),
  }));
}

/** Inject axe into the page and run it, within `AXE_PAGE_TIMEOUT_MS`. */
export async function runAxeOnPage(
  page: A11yPage,
  opts: { disable: readonly string[]; source?: string; timeoutMs?: number },
): Promise<SlackAxeViolation[]> {
  const run = async () => {
    const source = opts.source ?? (await loadAxeSource());
    if (!source) throw new Error("axe-core is not installed");
    // A string evaluates through the debugger protocol, so the page's CSP can't block it.
    await page.evaluate(source);
    return page.evaluate(axeInPage, {
      disable: [...opts.disable],
      maxViolations: MAX_VIOLATIONS,
      maxNodes: MAX_NODES,
    });
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      run(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("axe timed out")),
          opts.timeoutMs ?? AXE_PAGE_TIMEOUT_MS,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** A page hook for `VisualBrowser.shoot`: scan the page, never throw. */
export function axePageScanner(
  check: SlackReviewAccessibilityCheck,
  opts: { source?: string; timeoutMs?: number } = {},
) {
  return async (page: A11yPage): Promise<Pick<SlackA11yPageScan, "violations" | "error">> => {
    try {
      return { violations: await runAxeOnPage(page, { disable: check.rules.disable, ...opts }) };
    } catch (err) {
      return { error: errorText(err).slice(0, 120) };
    }
  };
}

/** The scan's findings and record from every page's results, with trace notes. */
export function accessibilityFindings(input: {
  check: SlackReviewAccessibilityCheck;
  scans: readonly SlackA11yPageScan[];
  routes: ReadonlyArray<{ path: string; files: string[] }>;
  trace?: SlackReviewTraceRecorder;
}): { comments: SlackReviewComment[]; record: SlackReviewA11yRecord } {
  const { trace } = input;
  for (const scan of input.scans) {
    if (scan.error) {
      trace?.note(
        `Accessibility: ${scan.route} at ${scan.width}px (${scan.side}) not scanned: ${scan.error}`,
      );
    }
  }
  if (!input.scans.length) {
    trace?.note("Accessibility skipped: no page was loaded");
    return {
      comments: [],
      record: {
        pages: 0,
        failed: 0,
        compared: false,
        scope: "all",
        issues: 0,
        existing: 0,
        reported: 0,
        byImpact: {},
        skipped: "no page was loaded",
      },
    };
  }
  const out = selectSlackA11yFindings(input);
  const { record } = out;
  trace?.note(
    `Accessibility: ${record.pages} page${record.pages === 1 ? "" : "s"} scanned${record.compared ? " against the base" : ""}, ${record.issues} ${record.scope === "new" ? "new " : ""}issue${record.issues === 1 ? "" : "s"} at ${input.check.minImpact} or above${record.existing ? ` (${record.existing} already on the base)` : ""}${record.scope === "changed-components" ? " in changed components" : ""}`,
  );
  for (const issue of out.issues) {
    trace?.note(`Accessibility: ${issue.impact} ${issue.rule} on ${issue.target} (${issue.route})`);
  }
  return { comments: out.comments, record };
}
