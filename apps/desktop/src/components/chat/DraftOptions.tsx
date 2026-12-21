import { useEffect, useState } from "react";
import type { Pin } from "@/lib/chatWorkspace";
import { possibleConflict } from "@/lib/chatReview";

export function DraftOptions({
  text,
  pins,
  excluded,
  toggle,
  depth,
  choose,
  replace,
  personal,
  instructions,
  extra,
}: {
  text: string;
  pins: Pin[];
  excluded: Pin[];
  toggle: (pin: Pin) => void;
  depth: string;
  choose: (v: string) => void;
  replace: (v: string) => void;
  personal: boolean;
  instructions: string;
  extra: string;
}) {
  const [history, save] = useState<string[]>([]);
  useEffect(() => {
    if (!personal || !text.trim() || text.length > 32000) return;
    const timer = setTimeout(
      () => save((rows) => [text, ...rows.filter((t) => t !== text)].slice(0, 8)),
      1200,
    );
    return () => clearTimeout(timer);
  }, [text, personal]);
  const warning = possibleConflict(text, instructions + "\n" + extra);
  return (
    <>
      <details className="draft-options">
        <summary>
          {depth || "Answer style"}
          {excluded.length > 0 && " · " + excluded.length + " omitted"}
          {warning && " · Check instructions"}
        </summary>
        <div>
          <label>
            Next answer{" "}
            <select value={depth} onChange={(e) => choose(e.target.value)}>
              <option value="">Default</option>
              <option>Concise</option>
              <option>Balanced</option>
              <option>Detailed</option>
            </select>
          </label>
          {warning && (
            <p role="status">
              Possible conflict with an earlier instruction about “{warning}”. Check the draft
              before sending.
            </p>
          )}
          {pins.length > 0 && <strong>Include in this message</strong>}
          {pins.map((p, i) => (
            <label key={i}>
              <input type="checkbox" checked={!excluded.includes(p)} onChange={() => toggle(p)} />
              {p.kind} · {p.value.slice(0, 80)}
            </label>
          ))}
          {history.some((t) => t !== text) && (
            <details>
              <summary>Recent drafts · text only</summary>
              <button type="button" onClick={() => save([])}>
                Clear draft history
              </button>
              {history
                .filter((t) => t !== text)
                .map((t, i) => (
                  <button
                    key={i}
                    type="button"
                    title={t}
                    onClick={() => {
                      if (text.length <= 32000 && text.trim())
                        save([text, ...history.filter((v) => v !== text)].slice(0, 8));
                      replace(t);
                    }}
                  >
                    {t.slice(0, 100)}
                  </button>
                ))}
            </details>
          )}
        </div>
      </details>
    </>
  );
}
