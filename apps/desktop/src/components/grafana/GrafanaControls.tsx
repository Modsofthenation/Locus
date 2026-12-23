import { useState } from "react";
import { GRAFANA_RANGES, parseGrafanaTime, type GrafanaDashboardVariable } from "@locus/shared";
import { IconClock, IconCopy } from "@/components/layout/Icons";
import { MenuItem, OverflowMenu } from "@/components/layout/OverflowMenu";
import { Select } from "@/components/layout/Select";
import { rangeLabel } from "@/lib/grafanaChart";
import { setGrafanaVariable, type GrafanaTimeRange } from "@/lib/grafanaNav";

const PRESETS: GrafanaTimeRange[] = [
  ...GRAFANA_RANGES.map((from) => ({ from, to: "now" })),
  { from: "now/d", to: "now" },
  { from: "now-1d/d", to: "now-1d/d" },
  { from: "now-30d", to: "now" },
];

export function RangePicker(props: {
  range: GrafanaTimeRange;
  onChange: (range: GrafanaTimeRange) => void;
}) {
  const { range } = props;
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [touched, setTouched] = useState(false);
  const custom = touched ? readRange(from, to) : { error: "" };
  return (
    <OverflowMenu
      className="grafana-range"
      toggleClassName="btn"
      ariaLabel={`Time range: ${rangeLabel(range)}`}
      label={
        <>
          <IconClock />
          <span>{rangeLabel(range)}</span>
        </>
      }
      onOpen={() => {
        setFrom(editable(range.from));
        setTo(editable(range.to));
        setTouched(false);
      }}
    >
      <div className="grafana-presets" role="none">
        {PRESETS.map((row) => (
          <MenuItem
            key={row.from}
            active={row.from === range.from && row.to === range.to}
            onClick={() => props.onChange(row)}
          >
            {rangeLabel(row)}
          </MenuItem>
        ))}
      </div>
      <form
        className="grafana-range-form"
        onSubmit={(event) => {
          event.preventDefault();
          // The menu item closes the menu as well as applying the range.
          event.currentTarget.querySelector<HTMLElement>("[data-value=apply]")?.click();
        }}
      >
        <label>
          From
          <input
            value={from}
            spellCheck={false}
            placeholder="now-3h"
            aria-label="Range from"
            onChange={(event) => {
              setFrom(event.target.value);
              setTouched(true);
            }}
          />
        </label>
        <label>
          To
          <input
            value={to}
            spellCheck={false}
            placeholder="now"
            aria-label="Range to"
            onChange={(event) => {
              setTo(event.target.value);
              setTouched(true);
            }}
          />
        </label>
        <p className={custom.error ? "warn" : ""} role={custom.error ? "alert" : undefined}>
          {custom.error || "Like now-3h, or 2026-01-31 14:00"}
        </p>
        <MenuItem
          value="apply"
          disabled={!custom.range}
          onClick={() => (custom.range ? props.onChange(custom.range) : undefined)}
        >
          Apply range
        </MenuItem>
      </form>
    </OverflowMenu>
  );
}

function readRange(from: string, to: string): { range?: GrafanaTimeRange; error?: string } {
  try {
    const now = Date.now();
    const start = parseGrafanaTime(from.trim() || "now-1h", now);
    const end = parseGrafanaTime(to.trim() || "now", now, true);
    if (start >= end) return { error: "From has to be before To." };
    const send = (value: string, fallback: string, at: number) => {
      const text = value.trim() || fallback;
      return text.startsWith("now") ? text : new Date(at).toISOString();
    };
    return { range: { from: send(from, "now-1h", start), to: send(to, "now", end) } };
  } catch {
    return { error: "Not a time Grafana understands." };
  }
}

/** ISO times are shown in the reader's own time zone, in a form they can edit. */
function editable(value: string): string {
  if (!value || value.startsWith("now")) return value;
  try {
    const date = new Date(parseGrafanaTime(value));
    const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString();
    return local.slice(0, 19).replace("T", " ");
  } catch {
    return value;
  }
}

export const REFRESH_OPTIONS = [
  { value: "0", label: "Manual" },
  { value: "15000", label: "Every 15s" },
  { value: "30000", label: "Every 30s" },
  { value: "60000", label: "Every 1m" },
  { value: "300000", label: "Every 5m" },
];

export function VariableBar(props: {
  variables: GrafanaDashboardVariable[];
  values: Record<string, string>;
}) {
  const shown = props.variables.filter((row) => !row.hidden && row.type !== "constant");
  if (!shown.length) return null;
  return (
    <div className="grafana-vars" role="group" aria-label="Dashboard variables">
      {shown.map((row) => {
        const value = props.values[row.name] ?? row.current;
        const label = row.label || row.name;
        return (
          <div className="grafana-var" key={row.name}>
            <span>{label}</span>
            {row.type === "textbox" || row.options.length === 0 ? (
              <TextVariable
                key={value}
                label={label}
                value={value}
                onChange={(next) => setGrafanaVariable(row.name, next)}
              />
            ) : row.multi ? (
              <MultiVariable
                label={label}
                value={value}
                options={row.options}
                onChange={(next) => setGrafanaVariable(row.name, next)}
              />
            ) : (
              <Select
                align="left"
                ariaLabel={label}
                value={value}
                options={
                  row.options.some((option) => option.value === value)
                    ? row.options.map((option) => ({ value: option.value, label: option.text }))
                    : [
                        { value, label: value || "None" },
                        ...row.options.map((option) => ({
                          value: option.value,
                          label: option.text,
                        })),
                      ]
                }
                onChange={(next) => setGrafanaVariable(row.name, next)}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

const ALL = new Set(["$__all", "__all", "All"]);

/** Several values are held as `a|b`, the form Grafana queries take them in. */
export function toggleVariableValue(value: string, option: string): string {
  if (ALL.has(option)) return option;
  const now = value.split("|").filter((row) => row && !ALL.has(row));
  const next = now.includes(option) ? now.filter((row) => row !== option) : [...now, option];
  // Nothing picked would match nothing, so the last value stays.
  return next.length ? next.join("|") : value;
}

function MultiVariable(props: {
  label: string;
  value: string;
  options: Array<{ text: string; value: string }>;
  onChange: (value: string) => void;
}) {
  const picked = new Set(props.value.split("|"));
  const names = props.options.filter((row) => picked.has(row.value)).map((row) => row.text);
  const text = names.length > 2 ? `${names.length} selected` : names.join(", ") || props.value;
  return (
    <OverflowMenu
      className="ui-select"
      toggleClassName="ui-select-toggle"
      align="left"
      title={props.label}
      ariaLabel={`${props.label}: ${text}`}
      label={<span className="ui-select-value">{text}</span>}
    >
      {props.options.map((row) => (
        <MenuItem
          key={row.value}
          checked={picked.has(row.value)}
          onClick={() => props.onChange(toggleVariableValue(props.value, row.value))}
        >
          {row.text}
        </MenuItem>
      ))}
    </OverflowMenu>
  );
}

function TextVariable(props: { label: string; value: string; onChange: (value: string) => void }) {
  const [text, setText] = useState(props.value);
  const commit = () => {
    if (text !== props.value) props.onChange(text);
  };
  return (
    <input
      aria-label={props.label}
      value={text}
      spellCheck={false}
      onChange={(event) => setText(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") commit();
      }}
    />
  );
}

export function CopyButton(props: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="btn small ghost"
      onClick={() => {
        void copyText(props.text).then((ok) => {
          if (!ok) return;
          setDone(true);
          window.setTimeout(() => setDone(false), 1500);
        });
      }}
    >
      <IconCopy />
      <span aria-live="polite">{done ? "Copied" : props.label}</span>
    </button>
  );
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
