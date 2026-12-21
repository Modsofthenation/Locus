import { useState } from "react";
import type { AgentSession } from "@locus/shared";
import { api } from "@/lib/api";
import { useStore } from "@/state/store";
import { dialogue } from "@/lib/conversation";
import { failures, latestCommands, notesFor } from "@/lib/chatTools";
import { pref } from "@/lib/chatWorkspace";
import { filesToAttachments } from "@/lib/attachments";
import { askPrompt } from "@/lib/dialog";

export async function fillVariables(template: string) {
  let result = template;
  for (const match of new Set(template.match(/\{\{[\w .-]+\}\}/g) ?? [])) {
    const value = await askPrompt({ title: match.slice(2, -2), value: "" });
    if (value === null) return;
    result = result.replaceAll(match, () => value);
  }
  return result;
}

export function PromptTools({
  session,
  value,
  update,
  files,
  selection,
}: {
  session: AgentSession;
  value: string;
  update: (s: string) => void;
  files: File[];
  selection: string;
}) {
  const { state } = useStore();
  const [other, setOther] = useState(session.id),
    [path, setPath] = useState(
      state.workspaceFocus?.sessionId === session.id ? state.workspaceFocus.path : "",
    ),
    [preview, setPreview] = useState(""),
    [kind, setKind] = useState(""),
    [issue, warn] = useState(""),
    [busy, setBusy] = useState(false);
  async function load(token: string, fn: () => Promise<string>) {
    setPreview("");
    warn("");
    setKind(token);
    setBusy(true);
    try {
      const content = await fn();
      if (!content) throw Error("No matching context is available.");
      setPreview(content);
    } catch (e) {
      warn(String(e));
    } finally {
      setBusy(false);
    }
  }
  const actions: Record<string, () => Promise<string>> = {
    files: async () => {
      if (!path.trim()) throw Error("Enter a workspace path.");
      const file = await api.workspaceFile(session.id, path);
      return file.path + "\n" + file.content;
    },
    changes: async () =>
      (await api.workspaceGitHunks(session.id)).items.map((h) => h.patch).join("\n"),
    terminal: async () => latestCommands(session.messages),
    errors: async () => failures(session.messages),
    selection: async () => selection,
    branch: async () => {
      const g = await api.workspaceGit(session.id);
      return [
        g.branch,
        g.ahead + " ahead · " + g.behind + " behind",
        ...g.files.map((f) => f.path),
      ].join("\n");
    },
    conversation: async () =>
      dialogue((await api.session(other)).messages)
        .map((m) => m.role + " · " + m.content)
        .join("\n\n"),
    agent: async () =>
      dialogue((await api.session(other)).messages)
        .filter((m) => m.role === "assistant")
        .at(-1)?.content ?? "",
    memory: async () =>
      notesFor(session)
        .map((n) => n.topic + " · " + n.text)
        .join("\n"),
  };
  const versions = pref<string[]>("versions." + session.id, []);
  return (
    <>
      <details
        open={
          /@(files|changes|terminal|errors|selection|branch|conversation|agent|memory)\b/.test(
            value,
          ) || undefined
        }
      >
        <summary>Reference preview</summary>
        <small>
          Choose a file or chat before previewing. Terminal and errors use visible chat tool output.
          Select text before opening Compose.
        </small>
        <div className="desk-row">
          <input
            aria-label="Workspace file"
            placeholder="Workspace file"
            value={path}
            onChange={(e) => setPath(e.target.value)}
          />
          <select value={other} aria-label="Source chat" onChange={(e) => setOther(e.target.value)}>
            {state.sessions
              .filter((s) => !s.archived)
              .map((s) => (
                <option key={s.id} value={s.id}>
                  {s.title}
                </option>
              ))}
          </select>
        </div>
        <div className="desk-row">
          {Object.entries(actions).map(([k, fn]) => (
            <button disabled={busy} key={k} onClick={() => void load(k, fn)}>
              @{k}
            </button>
          ))}
        </div>
        {files
          .filter((f) => /^image\/(png|jpeg|webp)$/.test(f.type))
          .map((file, i) => (
            <button
              key={i}
              className="btn"
              disabled={busy}
              onClick={() =>
                void load("OCR", async () => {
                  const [img] = await filesToAttachments([file]);
                  return (await api.chatOcr(session.id, img!.contentBase64)).text;
                })
              }
            >
              Local OCR · {file.name}
            </button>
          ))}
        {issue && <p role="alert">{issue}</p>}
        {preview && (
          <>
            <textarea
              aria-label="Reference content"
              value={preview}
              onChange={(e) => setPreview(e.target.value)}
            />
            <button
              className="btn"
              onClick={() => {
                const token = "@" + kind;
                const block = "[" + kind + "]\n" + preview;
                const pattern = new RegExp(token + "(?=\\s|$)");
                update(
                  pattern.test(value)
                    ? value.replace(pattern, () => block)
                    : value + "\n\n" + block,
                );
                setPreview("");
              }}
            >
              Insert reviewed text
            </button>
          </>
        )}
      </details>
      {versions.length > 0 && (
        <details>
          <summary>Draft versions · {versions.length}</summary>
          {versions.map((text, i) => (
            <button className="chat-result" key={i} onClick={() => update(text)}>
              {text.slice(0, 120)}
            </button>
          ))}
        </details>
      )}
    </>
  );
}
