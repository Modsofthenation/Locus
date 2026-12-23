import { useEffect, useState } from "react";
import {
  LOAD_PATH_TRACE_LIMIT,
  shortLoadPath,
  type LoadPathLayer,
  type LoadPathReview,
} from "@locus/shared";

/** How the changed files reach each other, and notes for the AI review. */
export function LoadPathPanel(props: {
  review: LoadPathReview | null;
  notes: string;
  busy: boolean;
  onNotes: (value: string) => void;
  onSave: () => void;
  onJumpToFile: (path: string) => void;
}) {
  const review = props.review;
  const [layerFilter, setLayerFilter] = useState<LoadPathLayer | null>(null);
  const [showAllTraces, setShowAllTraces] = useState(false);
  useEffect(() => {
    if (review) return;
    setLayerFilter(null);
    setShowAllTraces(false);
  }, [review]);
  const allPaths = review?.nodes.map((node) => node.path) ?? [];
  const traces = (review?.traces ?? []).filter((trace) => {
    if (!layerFilter || !review) return true;
    const seedLayer = review.nodes.find((node) => node.path === trace.seed)?.layer;
    return seedLayer === layerFilter || trace.hops.some((hop) => hop.layer === layerFilter);
  });
  const visible = showAllTraces ? traces : traces.slice(0, LOAD_PATH_TRACE_LIMIT);
  return (
    <section className="pr-loadpath">
      <h3>Load path</h3>
      {!review ? (
        <p className="hint">Traces appear once the pull files are loaded.</p>
      ) : (
        <>
          <p className="pr-loadpath-headline">{review.headline}</p>
          <p className="hint">{review.reasons.join(" · ")}</p>
          {review.layers.length ? (
            <div className="pr-loadpath-layers" role="group" aria-label="Filter traces by layer">
              {review.layers.map((layer) => (
                <button
                  key={layer}
                  type="button"
                  className={layerFilter === layer ? "active" : undefined}
                  aria-pressed={layerFilter === layer}
                  onClick={() => {
                    setLayerFilter((cur) => (cur === layer ? null : layer));
                    setShowAllTraces(false);
                  }}
                >
                  {layer}
                </button>
              ))}
            </div>
          ) : null}
          <h4>Traces</h4>
          {review.traces.length === 0 ? (
            <p className="hint">
              No cross-file traces from this diff. Each changed file is a leaf.
            </p>
          ) : traces.length === 0 ? (
            <p className="hint">No traces touch {layerFilter}.</p>
          ) : (
            <>
              <ul className="pr-loadpath-traces">
                {visible.map((trace) => {
                  const seedLayer = review.nodes.find((node) => node.path === trace.seed)?.layer;
                  return (
                    <li key={trace.seed} className="loadpath-trace">
                      <button
                        type="button"
                        className="loadpath-file"
                        onClick={() => props.onJumpToFile(trace.seed)}
                      >
                        <span className="patch-path" title={trace.seed}>
                          {shortLoadPath(trace.seed, allPaths)}
                        </span>
                        {seedLayer ? <span className="hint">{seedLayer}</span> : null}
                      </button>
                      {trace.hops.length ? (
                        <ol className="loadpath-hops">
                          {trace.hops.map((hop) => (
                            <li key={`${trace.seed}:${hop.path}:${hop.via}`}>
                              <span className="loadpath-arrow" aria-hidden>
                                →
                              </span>
                              <button
                                type="button"
                                className="loadpath-file"
                                onClick={() => props.onJumpToFile(hop.path)}
                              >
                                <span className="patch-path" title={hop.path}>
                                  {shortLoadPath(hop.path, allPaths)}
                                </span>
                                <span className="hint">
                                  {hop.layer} · {hop.via.replace(/_/g, " ")}
                                </span>
                              </button>
                            </li>
                          ))}
                        </ol>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
              {traces.length > visible.length ? (
                <button
                  type="button"
                  className="btn ghost loadpath-more"
                  onClick={() => setShowAllTraces(true)}
                >
                  Show {traces.length - visible.length} more traces
                </button>
              ) : null}
            </>
          )}
          {review.untestedSinks.length ? (
            <>
              <h4>Untested sinks</h4>
              <ul className="pr-loadpath-sinks">
                {review.untestedSinks.map((sink) => (
                  <li key={sink.path}>
                    <button
                      type="button"
                      className="loadpath-file"
                      onClick={() => props.onJumpToFile(sink.path)}
                    >
                      <span className="patch-path" title={sink.path}>
                        {shortLoadPath(sink.path, allPaths)}
                      </span>
                      <span className="hint">
                        {sink.layer} {sink.kind}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </>
      )}
      <div className="field">
        <label>Notes for the AI review</label>
        <textarea
          value={props.notes}
          onChange={(e) => props.onNotes(e.target.value)}
          rows={3}
          placeholder="Add context the reviewer should treat as ground truth — missing tests, known risk, what to ignore."
        />
      </div>
      <div className="row-actions">
        <button className="btn" disabled={props.busy} onClick={props.onSave}>
          Save notes
        </button>
      </div>
      <p className="hint">
        Saved notes are included when you Review with agent, next to the load path brief.
      </p>
    </section>
  );
}
