/** Reviews → Reviewers → a reviewer → Persona: the voice of its reviews, and one per PR author. */
import { useEffect, useState } from "react";
import {
  parseSlackAuthorPersonas,
  SLACK_REVIEW_PERSONA_INFO,
  SLACK_REVIEW_PERSONAS,
  type SlackReviewer,
  type SlackReviewPersona,
} from "@locus/shared";

interface AuthorRow {
  login: string;
  persona: SlackReviewPersona;
}

const toRows = (map: Record<string, SlackReviewPersona>): AuthorRow[] =>
  Object.entries(map).map(([login, persona]) => ({ login, persona }));

const toMap = (rows: AuthorRow[]) =>
  parseSlackAuthorPersonas(Object.fromEntries(rows.map((row) => [row.login, row.persona])));

const personaOptions = SLACK_REVIEW_PERSONAS.map((persona) => (
  <option key={persona} value={persona}>
    {SLACK_REVIEW_PERSONA_INFO[persona].label}
  </option>
));

export function SlackReviewerPersonaFields(props: {
  reviewer: SlackReviewer;
  onPatch: (patch: Partial<SlackReviewer>) => void;
}) {
  const { reviewer, onPatch } = props;
  const [rows, setRows] = useState(() => toRows(reviewer.authorPersonas));
  const saved = JSON.stringify(reviewer.authorPersonas);
  useEffect(() => {
    // Saved elsewhere: show it, unless it is what these rows (some maybe half typed) already save.
    setRows((current) =>
      JSON.stringify(toMap(current)) === saved ? current : toRows(reviewer.authorPersonas),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saved]);
  const commit = (next: AuthorRow[]) => {
    setRows(next);
    const authorPersonas = toMap(next);
    if (JSON.stringify(authorPersonas) !== saved) onPatch({ authorPersonas });
  };
  const change = (index: number, patch: Partial<AuthorRow>) =>
    rows.map((row, i) => (i === index ? { ...row, ...patch } : row));
  return (
    <>
      <div className="field">
        <label htmlFor={`reviewer-persona-${reviewer.id}`}>Persona</label>
        <select
          id={`reviewer-persona-${reviewer.id}`}
          value={reviewer.persona}
          data-testid={`slack-reviewer-persona-${reviewer.id}`}
          onChange={(e) => onPatch({ persona: e.target.value as SlackReviewPersona })}
        >
          {personaOptions}
        </select>
        <span className="hint">
          {SLACK_REVIEW_PERSONA_INFO[reviewer.persona].hint}
          {reviewer.persona === "none"
            ? ""
            : " Changes the wording only, in Slack and in comments on the pull request."}
        </span>
      </div>
      <div className="field" data-testid={`slack-reviewer-author-personas-${reviewer.id}`}>
        <label>Persona per PR author</label>
        {rows.map((row, index) => (
          <div key={index} className="slack-reviewer-persona-row">
            <input
              type="text"
              spellCheck={false}
              autoCapitalize="off"
              aria-label={`PR author ${index + 1}`}
              placeholder="Git login, e.g. alice"
              value={row.login}
              data-testid={`slack-reviewer-author-login-${index}`}
              onChange={(e) => setRows(change(index, { login: e.target.value }))}
              onBlur={() => commit(rows)}
            />
            <select
              aria-label={`Persona for PR author ${index + 1}`}
              value={row.persona}
              data-testid={`slack-reviewer-author-persona-${index}`}
              onChange={(e) =>
                commit(change(index, { persona: e.target.value as SlackReviewPersona }))
              }
            >
              {personaOptions}
            </select>
            <button
              type="button"
              className="btn small ghost"
              aria-label={`Remove PR author ${index + 1}`}
              onClick={() => commit(rows.filter((_, i) => i !== index))}
            >
              Remove
            </button>
          </div>
        ))}
        <button
          type="button"
          className="btn small ghost"
          data-testid={`slack-reviewer-author-persona-add-${reviewer.id}`}
          onClick={() => setRows((list) => [...list, { login: "", persona: "grumpy-staff" }])}
        >
          Add author
        </button>
        <span className="hint">
          Used for PRs this person opened, instead of the persona above. Pick None to keep their
          reviews neutral.
        </span>
      </div>
    </>
  );
}
