import type { FindOptions } from "@/lib/editorEdit";

const TOGGLES: Array<{ key: keyof FindOptions; label: string; text: string }> = [
  { key: "caseSensitive", label: "Match case", text: "Aa" },
  { key: "wholeWord", label: "Whole word", text: "ab" },
  { key: "regex", label: "Use regular expression", text: ".*" },
];

export function FindToggles({
  value,
  onChange,
}: {
  value: FindOptions;
  onChange: (next: FindOptions) => void;
}) {
  return (
    <span className="workspace-find-toggles" role="group" aria-label="Search options">
      {TOGGLES.map((row) => (
        <button
          key={row.key}
          type="button"
          className={value[row.key] ? "on" : ""}
          title={row.label}
          aria-label={row.label}
          aria-pressed={Boolean(value[row.key])}
          onClick={() => onChange({ ...value, [row.key]: !value[row.key] })}
        >
          {row.text}
        </button>
      ))}
    </span>
  );
}
