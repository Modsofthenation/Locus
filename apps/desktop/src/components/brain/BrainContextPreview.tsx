import { useMemo } from "react";
import { brainAgentContext, type BrainDocument } from "@locus/shared";

/** Rough, and labelled as such: about four characters to a token. */
function tokens(chars: number): string {
  return Math.max(1, Math.round(chars / 4)).toLocaleString();
}

export function BrainContextPreview(props: {
  doc: BrainDocument;
  repo?: string;
  label: string;
  onOpen: (memoryId: string) => void;
}) {
  const context = useMemo(() => brainAgentContext(props.doc, props.repo), [props.doc, props.repo]);
  const claims = useMemo(
    () => new Map(props.doc.memories.map((row) => [row.id, row.claim])),
    [props.doc.memories],
  );
  const list = (rows: typeof context.sent) => (
    <ul className="brain-why">
      {rows.map((row) => (
        <li key={row.id}>
          <button type="button" onClick={() => props.onOpen(row.id)}>
            <span>{claims.get(row.id)}</span>
            <small>{row.reason}</small>
          </button>
        </li>
      ))}
    </ul>
  );
  return (
    <div className="brain-preview" data-testid="brain-preview">
      <h3>What agents get</h3>
      <p className="hint">
        Agents working on {props.label} get this with every request. It is{" "}
        {context.text.length.toLocaleString()} characters, roughly {tokens(context.text.length)}{" "}
        tokens. They search for anything else.
      </p>
      <h4>Memories sent ({context.sent.length})</h4>
      {context.sent.length ? (
        list(context.sent)
      ) : (
        <p className="hint">None yet. Add one, or keep something from Review.</p>
      )}
      {context.held.length ? (
        <details>
          <summary>Not sent ({context.held.length})</summary>
          {list(context.held)}
        </details>
      ) : null}
      <details open={!context.sent.length}>
        <summary>Exact text</summary>
        <pre className="brain-exact" tabIndex={0}>
          {context.text}
        </pre>
      </details>
    </div>
  );
}
