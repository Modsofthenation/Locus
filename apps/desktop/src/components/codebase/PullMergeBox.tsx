import { useState, type ReactNode } from "react";
import {
  forgeLabel,
  latestPullReviews,
  pullMergeMethods,
  type LoadPathReview,
  type PullMergeMethod,
  type PullRequestDetail,
} from "@locus/shared";
import { Select } from "@/components/layout/Select";
import { formatAgo } from "@/lib/timeAgo";
import { checkTone, plural } from "./codebaseShared";

type Tone = "ok" | "bad" | "busy" | "muted";

const METHOD_KEY = "locus.mergeMethod";
const METHOD_LABEL: Record<PullMergeMethod, string> = {
  merge: "Merge commit",
  squash: "Squash",
  rebase: "Rebase",
};

function savedMethod(allowed: PullMergeMethod[]): PullMergeMethod {
  try {
    const saved = localStorage.getItem(METHOD_KEY);
    return allowed.find((method) => method === saved) ?? allowed[0]!;
  } catch {
    return allowed[0]!;
  }
}

function Row(props: { tone: Tone; title: string; children?: ReactNode }) {
  return (
    <li className="cb-merge-row">
      <span className={`check-dot ${props.tone}`} aria-hidden />
      <span>{props.title}</span>
      {props.children}
    </li>
  );
}

function names(rows: Array<{ author?: string }>): string {
  return rows.map((row) => row.author ?? "someone").join(", ");
}

/** Can this merge, what is in the way, and the button that does it. */
export function PullMergeBox(props: {
  pull: PullRequestDetail;
  loadPath: LoadPathReview | null;
  busy: boolean;
  onMerge: (method: PullMergeMethod) => void;
  onUpdate: (input: { state?: "open" | "closed"; draft?: boolean }) => void;
  onOpenChecks: () => void;
  onFix: () => void;
}) {
  const { pull, busy } = props;
  const methods = pullMergeMethods(pull.forge);
  const [method, setMethod] = useState(() => savedMethod(methods));

  if (pull.state === "merged" || pull.state === "closed") {
    return (
      <section className="cb-merge" aria-label="Merge">
        <ul>
          {pull.state === "merged" ? (
            <Row
              tone="ok"
              title={`Merged into ${pull.baseRef}${pull.mergedAt ? ` ${formatAgo(pull.mergedAt)}` : ""}`}
            />
          ) : (
            <Row tone="muted" title="Closed without merging">
              <button
                type="button"
                className="btn small"
                disabled={busy}
                onClick={() => props.onUpdate({ state: "open" })}
              >
                Reopen
              </button>
            </Row>
          )}
        </ul>
      </section>
    );
  }

  const reviews = latestPullReviews(pull.reviews);
  const approved = reviews.filter((row) => row.state === "approved");
  const against = reviews.filter((row) => row.state === "changes_requested");
  const failing = pull.checks.filter((row) => checkTone(row.status) === "bad");
  const running = pull.checks.filter((row) => checkTone(row.status) === "busy");
  const passed = pull.checks.filter((row) => row.status === "success");
  const conflicts = pull.mergeable === "conflicts";
  const draft = pull.state === "draft" || pull.draft === true;
  const stop = draft
    ? "Mark it ready for review first."
    : conflicts
      ? "Resolve the conflicts first."
      : undefined;

  return (
    <section className="cb-merge" aria-label="Merge" data-testid="pr-merge">
      <ul>
        {draft ? (
          <Row tone="muted" title="This is a draft">
            <button
              type="button"
              className="btn small"
              disabled={busy}
              onClick={() => props.onUpdate({ draft: false })}
            >
              Ready for review
            </button>
          </Row>
        ) : null}
        {against.length ? (
          <Row tone="bad" title={`Changes requested by ${names(against)}`} />
        ) : approved.length ? (
          <Row tone="ok" title={`Approved by ${names(approved)}`} />
        ) : (
          <Row
            tone={pull.reviewDecision === "review_required" ? "busy" : "muted"}
            title={
              pull.reviewDecision === "review_required" ? "A review is required" : "No reviews yet"
            }
          />
        )}
        {pull.reviewers?.length ? (
          <Row tone="busy" title={`Waiting for ${pull.reviewers.join(", ")}`} />
        ) : null}
        {!pull.checks.length ? (
          <Row tone="muted" title="No checks" />
        ) : failing.length ? (
          <Row
            tone="bad"
            title={`${plural(failing.length, "check")} failing: ${failing
              .slice(0, 3)
              .map((row) => row.name)
              .join(", ")}`}
          >
            <button type="button" className="btn small" onClick={props.onOpenChecks}>
              See why
            </button>
            <button type="button" className="btn small" disabled={busy} onClick={props.onFix}>
              Fix with agent
            </button>
          </Row>
        ) : running.length ? (
          <Row
            tone="busy"
            title={`${plural(running.length, "check")} running, ${passed.length} passed`}
          />
        ) : (
          <Row tone="ok" title={`${plural(passed.length, "check")} passed`} />
        )}
        {conflicts ? (
          <Row tone="bad" title={`Conflicts with ${pull.baseRef}`} />
        ) : pull.mergeable === "behind" ? (
          <Row tone="busy" title={`Behind ${pull.baseRef}`} />
        ) : pull.mergeable === "blocked" ? (
          <Row
            tone="busy"
            title={`${forgeLabel(pull.forge)} blocks the merge until its rules are met`}
          />
        ) : pull.mergeable === "clean" ? (
          <Row tone="ok" title={`No conflicts with ${pull.baseRef}`} />
        ) : null}
        {props.loadPath ? (
          <Row
            tone={
              props.loadPath.risk === "high"
                ? "bad"
                : props.loadPath.risk === "medium"
                  ? "busy"
                  : "ok"
            }
            title={`Load path risk is ${props.loadPath.risk}`}
          />
        ) : null}
      </ul>
      <div className="cb-merge-actions">
        <button
          type="button"
          className="btn primary"
          disabled={busy || Boolean(stop)}
          onClick={() => props.onMerge(method)}
        >
          Merge
        </button>
        <Select
          compact
          ariaLabel="Merge method"
          value={method}
          options={methods.map((value) => ({ value, label: METHOD_LABEL[value] }))}
          onChange={(value) => {
            setMethod(value);
            try {
              localStorage.setItem(METHOD_KEY, value);
            } catch {
              // The choice still holds for this pull request.
            }
          }}
        />
        {stop ? <span className="hint">{stop}</span> : null}
      </div>
    </section>
  );
}
