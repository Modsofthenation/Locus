import type { AgentSession } from "@locus/shared";
import { turnToolCalls, pathsIn, toolLane, type SwarmRun } from "@/lib/agentSwarm";
import type { SwarmLink } from "@/lib/swarmMetrics";
export function SwarmMap({
  rows,
  links,
  workspace,
  sessionOf,
  select,
}: {
  rows: SwarmRun[];
  links: SwarmLink[];
  workspace: boolean;
  sessionOf: (row: SwarmRun) => AgentSession | undefined;
  select: (row: SwarmRun) => void;
}) {
  const byKey = new Map(rows.map((r) => [r.key, r]));
  const files = new Map<string, { folder: string; path: string; agents: Map<SwarmRun, string> }>();
  for (const row of rows) {
    const s = sessionOf(row);
    if (!s) continue;
    const folder = row.workspace ?? row.key;
    for (const c of turnToolCalls(s)) {
      const lane = toolLane(c.name, c.arguments);
      if (!["edit", "read", "search"].includes(lane) || c.error || c.approval === "denied")
        continue;
      for (const path of pathsIn(c)) {
        const key = JSON.stringify([folder, path]);
        const file = files.get(key) ?? { folder, path, agents: new Map<SwarmRun, string>() };
        if (file.agents.get(row) !== "edit") file.agents.set(row, lane);
        files.set(key, file);
      }
    }
  }
  const edges = links.filter((l) => byKey.has(l.from) && byKey.has(l.to));
  const shown = [...files.values()]
    .map((f) => ({ ...f, conflict: [...f.agents.values()].filter((l) => l === "edit").length > 1 }))
    .filter((f) => workspace || f.conflict)
    .sort(
      (a, b) =>
        Number(b.conflict) - Number(a.conflict) ||
        a.folder.localeCompare(b.folder) ||
        a.path.localeCompare(b.path),
    );
  // One column per endpoint, with stable slots shared by edges that meet at a node.
  const graph = workspace
    ? shown.flatMap((f) =>
        [...f.agents].map(([r, lane]) => ({
          row: r,
          to: JSON.stringify([f.folder, f.path]),
          label: f.path,
          reverse: lane !== "edit",
          tone: f.conflict ? "var(--danger)" : lane === "edit" ? "var(--accent)" : "var(--ok)",
        })),
      )
    : edges.map((l) => ({
        row: byKey.get(l.from)!,
        to: l.to,
        label: byKey.get(l.to)!.tag ?? byKey.get(l.to)!.title,
        reverse: false,
        tone: "var(--accent)",
      }));
  const sources = [...new Set(graph.map((edge) => edge.row))];
  const targets = [...new Map(graph.map((edge) => [edge.to, edge.label])).entries()];
  const height = Math.max(1, sources.length, targets.length) * 34;
  const slot = (index: number, total: number) => (height * (index + 0.5)) / total;
  function node(row: SwarmRun) {
    return (
      <button title={row.title} key={row.key} onClick={() => select(row)}>
        {row.tag ?? row.title}
      </button>
    );
  }
  return (
    <>
      {graph.length > 0 &&
        graph.length <= 32 &&
        graph.length <= 2 * Math.max(sources.length, targets.length) && (
          <div className="swarm-graph" style={{ height }}>
            <div>{sources.map(node)}</div>
            <svg aria-hidden="true" viewBox={"0 0 200 " + height} preserveAspectRatio="none">
              {graph.map((edge) => {
                const a = slot(sources.indexOf(edge.row), sources.length);
                const b = slot(
                  targets.findIndex(([key]) => key === edge.to),
                  targets.length,
                );
                return (
                  <path
                    key={JSON.stringify([edge.row.key, edge.to])}
                    d={"M0 " + a + " C110 " + a + " 90 " + b + " 200 " + b}
                    fill="none"
                    stroke={edge.tone}
                    strokeDasharray="6 4"
                    strokeWidth="2"
                    style={{ animationDirection: edge.reverse ? "reverse" : "normal" }}
                  />
                );
              })}
            </svg>
            <div>
              {targets.map(([key, label]) =>
                workspace ? (
                  <span title={label} key={key}>
                    {label.length <= 22 ? label : label.split(/[\\/]/).at(-1)}
                  </span>
                ) : (
                  node(byKey.get(key)!)
                ),
              )}
            </div>
          </div>
        )}
      {!workspace &&
        edges.map((l) => (
          <div key={JSON.stringify([l.from, l.to])} className="swarm-entry swarm-edge">
            {node(byKey.get(l.from)!)} <span>→ {l.kind} →</span> {node(byKey.get(l.to)!)}
          </div>
        ))}
      {shown.map((f) => (
        <div key={JSON.stringify([f.folder, f.path])} className="swarm-entry swarm-file">
          <strong className={f.conflict ? "swarm-fault" : ""}>
            {f.conflict ? "Shared edit · " : ""}
            {f.path}
            <small>{f.folder}</small>
          </strong>
          {[...f.agents].map(([r, lane]) => (
            <span key={r.key}>
              {lane} {node(r)}
            </span>
          ))}
        </div>
      ))}
      {!shown.length && (workspace || !edges.length) && (
        <p>{workspace ? "No file activity this turn." : "No recent handoffs or shared edits."}</p>
      )}
    </>
  );
}
