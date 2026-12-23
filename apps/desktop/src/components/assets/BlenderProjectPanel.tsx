import { useCallback, useEffect, useState } from "react";
import { BusyButton } from "@/components/layout/Skeleton";
import { api, type BlenderEditorJob, type BlenderStatus } from "@/lib/api";
import { askConfirm } from "@/lib/dialog";
import { BlenderJobResult } from "./BlenderJobResult";

type Action = BlenderEditorJob["action"];
type Format = "glb" | "fbx" | "obj" | "stl";

const DEFAULT_NEW_FILE = "assets/model.blend";
const ACTIONS: Array<{ id: Action; label: string; busy: string }> = [
  { id: "inspect", label: "Inspect", busy: "Inspecting…" },
  { id: "validate", label: "Validate", busy: "Validating…" },
  { id: "render", label: "Render", busy: "Rendering…" },
];

export function BlenderProjectPanel({ sessionId }: { sessionId: string }) {
  const [status, setStatus] = useState<BlenderStatus | null>(null);
  const [job, setJob] = useState<BlenderEditorJob | null>(null);
  const [file, setFile] = useState("");
  const [newFile, setNewFile] = useState(DEFAULT_NEW_FILE);
  const [script, setScript] = useState("");
  const [review, setReview] = useState<{ path: string; text: string } | null>(null);
  const [format, setFormat] = useState<Format>("glb");
  const [error, setError] = useState("");

  const refreshStatus = useCallback(async () => {
    const next = await api.blenderStatus(sessionId);
    setStatus(next);
    setFile((current) => (next.blend.includes(current) ? current : (next.blend[0] ?? "")));
    setScript((current) => (next.scripts.includes(current) ? current : (next.scripts[0] ?? "")));
  }, [sessionId]);

  useEffect(() => {
    setJob(null);
    setStatus(null);
    setReview(null);
    setError("");
    let active = true;
    const refresh = () =>
      void api
        .latestBlenderJob(sessionId)
        .then(({ job: current }) => {
          if (active && current)
            setJob((previous) =>
              !previous || previous.id === current.id || previous.startedAt <= current.startedAt
                ? current
                : previous,
            );
        })
        .catch(() => undefined);
    refresh();
    const timer = window.setInterval(refresh, 4000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [sessionId]);

  // A finished job can add files, whether this panel or the agent started it.
  useEffect(() => {
    if (job?.status === "running") return;
    void refreshStatus().catch((cause: unknown) =>
      setError(cause instanceof Error ? cause.message : String(cause)),
    );
  }, [refreshStatus, job?.id, job?.status]);

  useEffect(() => {
    if (job?.status !== "running") return;
    const id = job.id;
    const timer = window.setInterval(() => {
      void api
        .getBlenderJob(sessionId, id)
        .then(setJob)
        .catch((cause) => setError(cause instanceof Error ? cause.message : String(cause)));
    }, 1500);
    return () => window.clearInterval(timer);
  }, [sessionId, job?.id, job?.status]);

  async function run(action: Action, target = file) {
    if (job?.status === "running" || !target) return;
    if (
      action === "script" &&
      !(await askConfirm({
        title: "Run this script?",
        body: `${script} will run on ${target}. It runs on your computer with your permissions and can change files. Only run a script you have read and trust.`,
        confirmLabel: "Run script",
      }))
    )
      return;
    setError("");
    try {
      setJob(
        await api.startBlenderJob(sessionId, {
          action,
          file: target,
          ...(action === "script" ? { script } : {}),
          ...(action === "export" ? { format } : {}),
        }),
      );
      if (action === "create") setFile(target);
      if (action === "script") setReview(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  async function showScript() {
    setError("");
    try {
      const { content } = await api.workspaceFile(sessionId, script);
      setReview({ path: script, text: content });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  const running = job?.status === "running" ? job.action : null;
  const off = Boolean(running) || status?.installed === false;
  const files = status?.blend ?? [];
  return (
    <section className="blender-panel" aria-label="Blender project tools">
      <div className="blender-panel-head">
        <h2>Blender</h2>
        {status?.installed ? (
          <span className="pill" title={status.path}>
            {status.version ? `Version ${status.version}` : "Installed"}
          </span>
        ) : null}
      </div>
      {status && !status.installed ? (
        <p className="blender-missing" role="alert">
          {status.message}{" "}
          <button className="btn small ghost" type="button" onClick={() => void refreshStatus()}>
            Check again
          </button>
        </p>
      ) : null}

      {files.length ? (
        <>
          <select
            aria-label="Blender file"
            value={file}
            onChange={(event) => setFile(event.target.value)}
          >
            {files.map((path) => (
              <option key={path}>{path}</option>
            ))}
          </select>
          <div className="blender-panel-row">
            {ACTIONS.map((row) => (
              <BusyButton
                key={row.id}
                className="btn small"
                disabled={off || !file}
                busy={running === row.id}
                busyLabel={row.busy}
                onClick={() => void run(row.id)}
              >
                {row.label}
              </BusyButton>
            ))}
            <BusyButton
              className="btn small primary"
              disabled={off || !file}
              busy={running === "export"}
              busyLabel="Exporting…"
              onClick={() => void run("export")}
            >
              Export
            </BusyButton>
            <select
              aria-label="Export format"
              value={format}
              onChange={(event) => setFormat(event.target.value as Format)}
            >
              <option value="glb">GLB (links to Games)</option>
              <option value="fbx">FBX</option>
              <option value="obj">OBJ with textures (.zip)</option>
              <option value="stl">STL</option>
            </select>
          </div>
        </>
      ) : status ? (
        <p className="hint">No .blend files in this folder yet.</p>
      ) : null}

      <details open={Boolean(status) && !files.length}>
        <summary>New scene</summary>
        <div className="blender-panel-row">
          <input
            className="grow"
            aria-label="New .blend file"
            value={newFile}
            onChange={(event) => setNewFile(event.target.value)}
          />
          <BusyButton
            className="btn small"
            disabled={off || !newFile.trim()}
            busy={running === "create"}
            busyLabel="Creating…"
            onClick={() => void run("create", newFile.trim())}
          >
            Create
          </BusyButton>
        </div>
      </details>

      {status?.scripts.length && file ? (
        <details>
          <summary>Run a script</summary>
          <div className="blender-panel-row">
            <select
              className="grow"
              aria-label="Blender script"
              value={script}
              onChange={(event) => {
                setScript(event.target.value);
                setReview(null);
              }}
            >
              {status.scripts.map((path) => (
                <option key={path}>{path}</option>
              ))}
            </select>
            <button className="btn small" type="button" onClick={() => void showScript()}>
              Review
            </button>
            <BusyButton
              className="btn small"
              disabled={off || review?.path !== script}
              busy={running === "script"}
              busyLabel="Running…"
              title={review?.path === script ? undefined : "Review the script first"}
              onClick={() => void run("script")}
            >
              Run
            </BusyButton>
          </div>
          {review ? (
            <pre className="blender-script" tabIndex={0} aria-label="Blender script">
              <code>{review.text}</code>
            </pre>
          ) : null}
        </details>
      ) : null}

      {error ? (
        <p role="alert" className="hint">
          {error}
        </p>
      ) : null}
      {job ? <BlenderJobResult key={job.id} sessionId={sessionId} job={job} /> : null}
    </section>
  );
}
