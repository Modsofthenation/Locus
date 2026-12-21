import { useEffect, useRef, useState, type ReactNode } from "react";
import type { SwarmRun } from "@/lib/agentSwarm";

// Keep a keyboard target for every run. Mount actions and ticking clocks only near the viewport.
function VirtualRun({ row, children }: { row: SwarmRun; children: ReactNode }) {
  const ref = useRef<HTMLLIElement>(null);
  const [visible, setVisible] = useState(false);
  const [focused, setFocused] = useState(false);
  const height = useRef(88);
  useEffect(() => {
    const item = ref.current;
    if (!item) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry) return;
        if (entry.boundingClientRect.height) height.current = entry.boundingClientRect.height;
        setVisible(entry.isIntersecting);
      },
      { rootMargin: "400px" },
    );
    observer.observe(item);
    return () => observer.disconnect();
  }, []);
  const mounted = visible || focused;
  return (
    <li
      className="swarm-roster-item"
      ref={ref}
      style={mounted ? undefined : { height: height.current }}
      tabIndex={mounted ? -1 : 0}
      aria-label={mounted ? undefined : row.title}
      onFocus={() => setFocused(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false);
      }}
    >
      {mounted ? children : null}
    </li>
  );
}
export function SwarmRoster({
  rows,
  render,
}: {
  rows: SwarmRun[];
  render: (r: SwarmRun) => ReactNode;
}) {
  const virtual = rows.length > 40 && typeof IntersectionObserver === "function";
  return (
    <ol className="swarm-roster" aria-label="Runs in the swarm">
      {rows.map((row) =>
        virtual ? (
          <VirtualRun key={row.key} row={row}>
            {render(row)}
          </VirtualRun>
        ) : (
          <li key={row.key} className="swarm-roster-item">
            {render(row)}
          </li>
        ),
      )}
    </ol>
  );
}
