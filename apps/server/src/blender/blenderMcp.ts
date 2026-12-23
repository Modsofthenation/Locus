import type { LocusMcpTool } from "../integrations/locusMcp.js";
import type { SessionService } from "../session/sessions.js";
import {
  blenderImage,
  blenderJob,
  isBlenderAction,
  isBlenderExportFormat,
  latestBlenderJob,
  readBlenderScript,
  restoreBlenderJobs,
  startBlenderJob,
  waitForBlenderJob,
  type BlenderJob,
} from "./runner.js";

/** How long an approved script holds the tool call before the agent polls instead. */
const SCRIPT_WAIT_MS = 4 * 60_000;
const MAX_RESULT_WAIT_MS = 30_000;
const MAX_RESULT_CHARS = 40_000;

export const BLENDER_MCP_INSTRUCTIONS = [
  "Blender Asset Builder runs against a real Host .blend file, not the HTML asset canvas.",
  "Use blender_editor to inspect, validate, render or export; follow with blender_result until succeeded or failed.",
  "For creation, use action=create with a new workspace-relative .blend path; never overwrite an existing asset.",
  "To edit a scene, write a focused project-relative .py script, then call blender_editor with action=script, file and script. The operator sees the whole script and approves or denies it. When approved, the scene is saved and the same call returns the result and a render. Look at the render, then fix or continue.",
  "If the operator denies a script, read their note and change the script. Do not ask them to run it by hand.",
  "Do not run scripts from untrusted projects: they run with the user's own permissions.",
  "After an edit, run validate and resolve its warnings: scale, missing materials or UVs, open and non-manifold edges.",
  "Blender background jobs disable automatic embedded scripts. Review error logs and report actual results.",
].join(" ");

export function blenderMcpTools(): LocusMcpTool[] {
  return [
    {
      name: "blender_editor",
      description:
        "Run a local Blender operation on a project-relative .blend file: create a new scene, inspect it (dimensions, transforms, UVs, materials, modifiers, topology), validate it, render a PNG, or export GLB/FBX/OBJ/STL. action=script runs a project .py file on the scene after the operator approves it, then returns the result with a render.",
      inputSchema: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: ["create", "inspect", "validate", "render", "export", "script"],
          },
          file: { type: "string", description: "Workspace-relative .blend file path" },
          format: {
            type: "string",
            enum: ["glb", "fbx", "obj", "stl"],
            description: "Required for export. A GLB export becomes linkable in Games.",
          },
          script: {
            type: "string",
            description:
              "Required for script: workspace-relative .py file. The operator reads and approves it before it runs.",
          },
        },
        required: ["action", "file"],
        additionalProperties: false,
      },
    },
    {
      name: "blender_result",
      description:
        "Read the result of a Blender job, including scene inspection and logs. Render jobs can return a PNG image.",
      inputSchema: {
        type: "object",
        properties: {
          jobId: { type: "string" },
          waitMs: {
            type: "number",
            description: "Wait up to 30000ms for the job to finish",
          },
        },
        additionalProperties: false,
      },
    },
  ];
}
export function isBlenderMcpTool(name: string): boolean {
  return name === "blender_editor" || name === "blender_result";
}

type BlenderToolResult = {
  ok: boolean;
  output: string;
  screenshotBase64?: string;
  screenshotMime?: string;
};

/** The job as JSON. A huge scene lists fewer objects rather than being cut mid-way. */
export function formatBlenderJob(job: BlenderJob): string {
  const full = JSON.stringify(job);
  const data = job.data as { objects?: unknown[] } | undefined;
  if (full.length <= MAX_RESULT_CHARS || !Array.isArray(data?.objects)) {
    return full.length <= MAX_RESULT_CHARS ? full : `${full.slice(0, MAX_RESULT_CHARS)}…`;
  }
  const objects = [...data.objects];
  const shown = () =>
    JSON.stringify({
      ...job,
      data: { ...data, objects, objectsShown: `${objects.length} of ${data.objects!.length}` },
    });
  let text = shown();
  while (text.length > MAX_RESULT_CHARS && objects.length) {
    objects.length = Math.floor(objects.length / 2);
    text = shown();
  }
  return text.length <= MAX_RESULT_CHARS ? text : `${text.slice(0, MAX_RESULT_CHARS)}…`;
}

async function jobResult(job: BlenderJob, sessionId: string): Promise<BlenderToolResult> {
  const image =
    job.image && job.status === "succeeded" ? await blenderImage(job.id, sessionId) : undefined;
  return {
    ok: job.status !== "failed",
    output:
      formatBlenderJob(job) +
      (job.status === "running" ? "\nOperation still running; poll blender_result." : ""),
    ...(image ? { screenshotBase64: image.toString("base64"), screenshotMime: "image/png" } : {}),
  };
}

async function runApprovedScript(
  root: string,
  sessionId: string,
  file: string,
  source: string,
): Promise<BlenderToolResult> {
  const job = await startBlenderJob({
    root,
    sessionId,
    action: "script",
    file,
    source,
    preview: true,
  });
  return jobResult((await waitForBlenderJob(job.id, sessionId, SCRIPT_WAIT_MS)) ?? job, sessionId);
}

async function runScript(
  sessions: SessionService,
  root: string,
  sessionId: string,
  args: Record<string, unknown>,
  opts: { approvedScript?: string; signal?: AbortSignal },
): Promise<BlenderToolResult> {
  if (typeof args.file !== "string") return { ok: false, output: "file is required" };
  if (opts.approvedScript !== undefined) {
    return runApprovedScript(root, sessionId, args.file, opts.approvedScript);
  }
  const source = await readBlenderScript(root, args.script);
  const card = await sessions.approveBlenderScript(
    sessionId,
    { file: args.file, script: String(args.script), source },
    opts.signal,
  );
  let result: BlenderToolResult;
  if (!card.approved) result = { ok: false, output: card.reason };
  else {
    result = await runApprovedScript(root, sessionId, args.file, source).catch(
      (error: unknown) => ({
        ok: false,
        output: error instanceof Error ? error.message : String(error),
      }),
    );
  }
  await card.finish({ ok: result.ok, output: result.output });
  return result;
}

export async function executeBlenderMcp(
  sessions: SessionService,
  sessionId: string,
  name: string,
  args: Record<string, unknown>,
  opts: { approvedScript?: string; signal?: AbortSignal } = {},
): Promise<BlenderToolResult> {
  try {
    const root = await sessions.blenderProjectRoot(sessionId);
    await restoreBlenderJobs(root, sessionId);
    if (name === "blender_editor") {
      if (!isBlenderAction(args.action)) return { ok: false, output: "Invalid Blender action" };
      if (args.action === "script") return await runScript(sessions, root, sessionId, args, opts);
      if (typeof args.file !== "string") return { ok: false, output: "file is required" };
      if (args.action === "export" && !isBlenderExportFormat(args.format))
        return { ok: false, output: "format must be glb, fbx, obj or stl" };
      const job = await startBlenderJob({
        root,
        sessionId,
        action: args.action,
        file: args.file,
        ...(isBlenderExportFormat(args.format) ? { format: args.format } : {}),
        onSuccess: (done, folder) => sessions.design.publishBlenderExport(sessionId, done, folder),
      });
      return {
        ok: true,
        output: JSON.stringify({
          jobId: job.id,
          status: job.status,
          next: "Poll blender_result until complete.",
        }),
      };
    }
    if (name === "blender_result") {
      const wait =
        typeof args.waitMs === "number" && Number.isFinite(args.waitMs)
          ? Math.min(MAX_RESULT_WAIT_MS, Math.max(0, args.waitMs))
          : 0;
      const id =
        typeof args.jobId === "string" ? args.jobId : (latestBlenderJob(sessionId)?.id ?? "");
      const job = wait ? await waitForBlenderJob(id, sessionId, wait) : blenderJob(id, sessionId);
      if (!job) return { ok: false, output: "Blender job not found in this session" };
      return await jobResult(job, sessionId);
    }
    return { ok: false, output: "Unknown Blender tool" };
  } catch (error) {
    return { ok: false, output: error instanceof Error ? error.message : String(error) };
  }
}
