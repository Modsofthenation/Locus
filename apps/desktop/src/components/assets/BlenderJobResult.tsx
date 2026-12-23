import type { BlenderEditorJob } from "@/lib/api";

type SceneObject = {
  name: string;
  type: string;
  dimensions?: number[];
  triangles?: number;
  uvLayers?: string[];
  materials?: Array<string | null>;
  modifiers?: Array<{ name: string; type: string }>;
  openEdges?: number;
  nonManifoldEdges?: number;
};
type SceneReport = {
  objects: SceneObject[];
  objectCount?: number;
  dimensions?: number[] | null;
  triangles?: number;
  units?: { system?: string; scaleLength?: number };
  camera?: string | null;
  lights?: string[];
  materials?: unknown[];
  actions?: Array<{ name: string }>;
  warnings?: string[];
  missingImages?: string[];
};
type RenderReport = { width?: number; height?: number; notes?: string[] };
type JobData = Partial<SceneReport> &
  RenderReport & {
    export?: string;
    bytes?: number;
    preview?: RenderReport;
    previewError?: string;
  };

const TITLES: Record<BlenderEditorJob["action"], string> = {
  create: "Create scene",
  inspect: "Inspect",
  validate: "Validate",
  render: "Render",
  export: "Export",
  script: "Script",
};

function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Blender lengths are units × scale; metric scenes read best in metres. */
export function formatBlenderSize(
  dimensions?: number[] | null,
  units?: { system?: string; scaleLength?: number },
): string {
  if (!dimensions?.length) return "—";
  const metric = units?.system === "METRIC";
  const scale = metric ? (units?.scaleLength ?? 1) : 1;
  const text = dimensions
    .map((value) => (value * scale).toLocaleString("en-US", { maximumFractionDigits: 3 }))
    .join(" × ");
  return metric ? `${text} m` : text;
}

function Notes({ items }: { items?: string[] }) {
  if (!items?.length) return null;
  return (
    <ul>
      {items.map((item) => (
        <li key={item}>{item}</li>
      ))}
    </ul>
  );
}

function meshState(row: SceneObject): string {
  if (row.nonManifoldEdges) return `${row.nonManifoldEdges} non-manifold`;
  if (row.openEdges) return `${row.openEdges} open`;
  return row.openEdges === 0 ? "Closed" : "—";
}

function Scene({ data }: { data: SceneReport }) {
  const facts: Array<[string, string]> = [
    ["Size", formatBlenderSize(data.dimensions, data.units)],
    ["Triangles", (data.triangles ?? 0).toLocaleString("en-US")],
    ["Objects", String(data.objectCount ?? data.objects.length)],
    ["Materials", String(data.materials?.length ?? 0)],
    ["Camera", data.camera ?? "None"],
    ["Lights", String(data.lights?.length ?? 0)],
    ...(data.actions?.length
      ? ([["Animations", data.actions.map((row) => row.name).join(", ")]] as [string, string][])
      : []),
  ];
  return (
    <>
      <dl className="blender-facts">
        {facts.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {data.warnings ? (
        data.warnings.length ? (
          <div>
            <strong>
              {data.warnings.length} {data.warnings.length === 1 ? "warning" : "warnings"}
            </strong>
            <Notes items={data.warnings} />
          </div>
        ) : (
          <p>No problems found.</p>
        )
      ) : null}
      <div className="blender-objects" tabIndex={0} role="region" aria-label="Scene objects">
        <table>
          <thead>
            <tr>
              <th>Object</th>
              <th>Size</th>
              <th className="num">Triangles</th>
              <th>UVs</th>
              <th>Materials</th>
              <th>Edges</th>
            </tr>
          </thead>
          <tbody>
            {data.objects.slice(0, 200).map((row) => (
              <tr key={row.name}>
                <td title={row.modifiers?.map((item) => item.name).join(", ")}>
                  {row.name} <span className="hint">{row.type.toLowerCase()}</span>
                </td>
                <td>{formatBlenderSize(row.dimensions, data.units)}</td>
                <td className="num">{row.triangles?.toLocaleString("en-US") ?? "—"}</td>
                <td>{row.uvLayers ? row.uvLayers.join(", ") || "None" : "—"}</td>
                <td>{row.materials?.filter(Boolean).join(", ") || "—"}</td>
                <td>{meshState(row)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {data.objects.length > 200 ? (
        <p className="hint">Showing the first 200 of {data.objects.length} objects.</p>
      ) : null}
    </>
  );
}

export function BlenderJobResult({ sessionId, job }: { sessionId: string; job: BlenderEditorJob }) {
  const data = (job.data ?? {}) as JobData;
  const base = `/api/sessions/${encodeURIComponent(sessionId)}/blender/jobs/${encodeURIComponent(job.id)}`;
  const done = job.status === "succeeded";
  const render = data.preview ?? data;
  return (
    <div className="blender-result">
      <p role="status" className={job.status === "failed" ? "failed" : undefined}>
        <strong>{TITLES[job.action]}</strong>
        {job.file ? ` · ${job.file}` : ""} ·{" "}
        {job.status === "running" ? "running…" : done ? "done" : `failed: ${job.message ?? ""}`}
      </p>
      {done && job.message?.includes(". ") ? (
        <p>{job.message.slice(job.message.indexOf(". ") + 2)}</p>
      ) : null}
      {done && data.export ? (
        <p>
          <a className="btn small" download href={`${base}/export`}>
            Download{" "}
            {data.export.endsWith(".zip")
              ? "OBJ .zip"
              : data.export.split(".").pop()?.toUpperCase()}
            {data.bytes ? ` (${size(data.bytes)})` : ""}
          </a>
        </p>
      ) : null}
      {done && job.image ? (
        <img
          alt="Blender render"
          width={render.width}
          height={render.height}
          style={{ height: "auto", width: "auto" }}
          src={`${base}/image`}
        />
      ) : null}
      <Notes items={render.notes} />
      {data.previewError ? (
        <p>The script was saved, but the preview failed: {data.previewError}</p>
      ) : null}
      {Array.isArray(data.objects) ? <Scene data={data as SceneReport} /> : null}
      {job.log ? (
        <details open={job.status === "failed"}>
          <summary>Blender log</summary>
          <pre className="blender-script">
            <code>{job.log}</code>
          </pre>
        </details>
      ) : null}
    </div>
  );
}
