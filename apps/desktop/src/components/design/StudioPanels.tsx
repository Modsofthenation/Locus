import { useEffect, useState } from "react";
import {
  CANVAS_MANAGED_TOKENS,
  parseCanvasTokens,
  setCanvasToken,
  type DesignAuditIssue,
  type DesignComment,
} from "@locus/shared";
import { DesignChecksPanel } from "./DesignChecksPanel";
import { DesignCommentsPanel } from "./DesignCommentsPanel";
import { TokenRow } from "./DesignTokensPanel";
import { auditDraft, compareAudits, tapTarget, type StudioPaint } from "./studioAudit";

export function StudioChecks(props: {
  html: string;
  width: number;
  paint: StudioPaint;
  disabled: boolean;
  focus: (selector: string) => void;
  suggest: (issues: DesignAuditIssue[]) => void;
  ask: (issues: DesignAuditIssue[]) => void;
}) {
  const { html, width, paint } = props;
  const [issues, setIssues] = useState<DesignAuditIssue[] | null>(null);
  const [running, run] = useState(true);
  const [error, warn] = useState("");
  const [round, again] = useState(0);
  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      run(true);
      auditDraft(html, width, paint)
        .then((found) => {
          if (!active) return;
          setIssues(found);
          warn("");
        })
        .catch((e) => {
          if (!active) return;
          setIssues(null);
          warn(e instanceof Error ? e.message : String(e));
        })
        .finally(() => {
          if (active) run(false);
        });
    }, 400);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [html, width, paint, round]);
  return (
    <>
      <DesignChecksPanel
        issues={issues}
        running={running}
        viewportLabel={width + "px board"}
        minTarget={tapTarget(width)}
        onRun={() => again((n) => n + 1)}
        onFocus={(issue) => props.focus(issue.selector)}
        onAskAgent={() => props.ask(issues ?? [])}
      />
      {error && <p role="alert">{error}</p>}
      <button
        className="primary"
        disabled={props.disabled || running || !issues?.length}
        onClick={() => props.suggest(issues ?? [])}
      >
        ✦ Suggest fixes
      </button>
    </>
  );
}

/** What a pending AI suggestion does to the design checks, before it is accepted. */
export function StudioReviewChecks(props: {
  before: string;
  after: string;
  width: number;
  paint: StudioPaint;
}) {
  const { before, after, width, paint } = props;
  const [result, show] = useState<ReturnType<typeof compareAudits> | string>("Running checks…");
  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      show("Running checks…");
      Promise.all([auditDraft(before, width, paint), auditDraft(after, width, paint)])
        .then(([a, b]) => {
          if (active) show(compareAudits(a, b));
        })
        .catch((e) => {
          if (active) show(e instanceof Error ? e.message : String(e));
        });
    }, 300);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [before, after, width, paint]);
  if (typeof result === "string") return <p role="status">{result}</p>;
  return (
    <div role="status" className="studio-review-checks">
      <strong>
        Checks at {width}px: fixes {result.fixed.length}, adds {result.added.length}
      </strong>
      {result.added.length > 0 && (
        <ul>
          {result.added.slice(0, 8).map((issue, i) => (
            <li key={i}>{issue.message}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function StudioTokens(props: {
  html: string;
  painted: boolean;
  disabled: boolean;
  preview: (name: string, value: string) => void;
  commit: (html: string) => void;
}) {
  const tokens = parseCanvasTokens(props.html).filter(
    (token) => !props.painted || !CANVAS_MANAGED_TOKENS.has(token.name),
  );
  return (
    <section className="design-side-section" aria-label="Design tokens">
      <div className="design-side-head">
        <span>Tokens</span>
        <span className="meta">{tokens.length} total</span>
      </div>
      <p className="hint">
        {props.painted
          ? "Edits this board only. The palette and type scale come from the canvas toolbar."
          : "Edits this board only."}
      </p>
      {tokens.length ? (
        <ul className="design-token-list">
          {tokens.map((token) => (
            <TokenRow
              key={token.name}
              token={token}
              disabled={props.disabled}
              onPreview={props.preview}
              onApply={async (name, value) => {
                const next = setCanvasToken(props.html, name, value);
                if (next) props.commit(next);
              }}
            />
          ))}
        </ul>
      ) : (
        <p>This board has no other :root custom properties.</p>
      )}
    </section>
  );
}

export function StudioComments(props: {
  pins: DesignComment[];
  selected: number;
  disabled: boolean;
  focus: (selector: string) => void;
  comment: (note: string) => void;
  reply: (pin: DesignComment) => void;
  status: (pin: DesignComment, status: "open" | "resolved") => void;
  remove: (id: string) => void;
}) {
  const [note, write] = useState("");
  return (
    <>
      <DesignCommentsPanel
        pins={props.pins}
        busy={props.disabled}
        onFocus={(pin) => props.focus(pin.selector)}
        onReply={props.reply}
        onStatus={props.status}
        onDelete={(pin) => props.remove(pin.id!)}
        onClearResolved={() => props.remove("resolved")}
      />
      <textarea
        aria-label="New comment"
        placeholder={props.selected ? "Comment on the selection…" : "Select a layer to comment"}
        value={note}
        disabled={!props.selected}
        onChange={(e) => write(e.target.value)}
      />
      <button
        className="primary"
        disabled={props.disabled || !props.selected || !note.trim()}
        title="Apply this board to the canvas, pin the selection and put the note in chat"
        onClick={() => props.comment(note.trim())}
      >
        Apply board & comment
      </button>
    </>
  );
}
