/**
 * Inputs shared by the Slack reviewer card's sections: a clamped number and a one-per-line list,
 * each committed on blur.
 */
import { useEffect, useState, type ReactNode } from "react";
import {
  clampSlackReviewerNumber,
  SLACK_REVIEWER_LIMITS,
  type SlackReviewerNumberField,
} from "@locus/shared";

export function lines(value: string): string[] {
  return value
    .split(/[\n,]/)
    .map((row) => row.trim())
    .filter(Boolean);
}

export function NumberField(props: {
  label: string;
  field: SlackReviewerNumberField;
  value: number;
  hint?: ReactNode;
  disabled?: boolean;
  onCommit: (value: number) => void;
}) {
  const [text, setText] = useState(String(props.value));
  useEffect(() => setText(String(props.value)), [props.value]);
  const [min, max] = SLACK_REVIEWER_LIMITS[props.field];
  const commit = () => {
    const next = clampSlackReviewerNumber(props.field, text);
    setText(String(next));
    if (next !== props.value) props.onCommit(next);
  };
  return (
    <div className="field">
      <label htmlFor={`reviewer-${props.field}`}>{props.label}</label>
      <input
        id={`reviewer-${props.field}`}
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        value={text}
        disabled={props.disabled}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
        }}
      />
      {props.hint ? <span className="hint">{props.hint}</span> : null}
    </div>
  );
}

/** A whole number for a nested setting (`fixLoop.maxRounds`), clamped to `min`–`max` on blur. */
export function RangeNumberField(props: {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  hint?: ReactNode;
  disabled?: boolean;
  onCommit: (value: number) => void;
}) {
  const [text, setText] = useState(String(props.value));
  useEffect(() => setText(String(props.value)), [props.value]);
  const commit = () => {
    const n = Math.round(Number(text));
    const next = Number.isFinite(n) ? Math.min(props.max, Math.max(props.min, n)) : props.value;
    setText(String(next));
    if (next !== props.value) props.onCommit(next);
  };
  return (
    <div className="field">
      <label htmlFor={props.id}>{props.label}</label>
      <input
        id={props.id}
        type="number"
        inputMode="numeric"
        min={props.min}
        max={props.max}
        value={text}
        disabled={props.disabled}
        data-testid={props.id}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
        }}
      />
      {props.hint ? <span className="hint">{props.hint}</span> : null}
    </div>
  );
}

export function ListField(props: {
  label: string;
  value: string[];
  placeholder: string;
  hint?: ReactNode;
  testId?: string;
  onCommit: (value: string[]) => void;
}) {
  const [text, setText] = useState(props.value.join("\n"));
  useEffect(() => setText(props.value.join("\n")), [props.value]);
  return (
    <div className="field">
      <label>{props.label}</label>
      <textarea
        rows={3}
        spellCheck={false}
        value={text}
        placeholder={props.placeholder}
        data-testid={props.testId}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => {
          const next = lines(text);
          if (next.join("\n") !== props.value.join("\n")) props.onCommit(next);
        }}
      />
      {props.hint ? <span className="hint">{props.hint}</span> : null}
    </div>
  );
}
