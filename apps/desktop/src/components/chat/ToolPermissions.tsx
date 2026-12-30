import { useState } from "react";

interface Props {
  catalog: { name: string; description: string }[];
  value: string[];
  onChange: (names: string[]) => void;
}

export function ToolPermissions({ catalog, value, onChange }: Props) {
  const [query, setQuery] = useState("");
  const names = catalog.map((tool) => tool.name);
  // An empty allowlist grants all tools. Never produce it by removing the last tool.
  const selected = new Set(value.length ? value : names);
  const count = (group: string[]) => group.filter((name) => selected.has(name)).length;
  const enabled = count(names);
  const groups = [
    { label: "All Git commands", tools: names.filter((name) => name.startsWith("git_")) },
    { label: "Jira comments", tools: names.filter((name) => name === "jira_comment") },
    { label: "All Jira tools", tools: names.filter((name) => name.startsWith("jira_")) },
  ];
  const search = query.trim().toLowerCase().replace(/\s+/g, "_");
  const matches = catalog.filter(({ name }) => name.includes(search));

  function checkbox(tools: string[]) {
    const total = count(tools);
    const checked = total === tools.length;
    const locked = checked && total === enabled;
    return (
      <input
        type="checkbox"
        checked={checked}
        disabled={locked}
        title={locked ? "Select another tool first" : undefined}
        ref={(input) => {
          if (input) input.indeterminate = total > 0 && !checked;
        }}
        onChange={() => {
          const next = new Set(selected);
          for (const name of tools) {
            if (checked) next.delete(name);
            else next.add(name);
          }
          onChange([...next]);
        }}
      />
    );
  }

  return (
    <section className="tool-permissions" aria-label="Allowed tools">
      <div className="permission-heading">
        <strong>Allowed tools</strong>
        <span aria-live="polite">
          {enabled} of {names.length} enabled
        </span>
      </div>
      <div className="permission-shortcuts">
        {groups.map(
          ({ label, tools }) =>
            tools.length > 0 && (
              <label key={label}>
                {checkbox(tools)}
                {label}
                <small>
                  {count(tools)}/{tools.length}
                </small>
              </label>
            ),
        )}
      </div>
      <input
        type="search"
        aria-label="Find a tool"
        placeholder="Find a tool…"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      <div className="tool-checklist" key={search}>
        {matches.map(({ name, description }) => (
          <label key={name} title={description}>
            {checkbox([name])}
            {name}
          </label>
        ))}
        {!matches.length && <span>No matching tools</span>}
      </div>
      {enabled === 1 && <small>Keep at least one tool enabled.</small>}
    </section>
  );
}
