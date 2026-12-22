import { useCallback, useEffect, useState } from "react";
import type { AgentSession } from "@locus/shared";
import { api } from "@/lib/api";
import type { WorkspaceGitHunk } from "@/lib/apiTypes";
import { askConfirm } from "@/lib/dialog";
import { latestTurnOutcome } from "@/lib/turnOutcome";

export function ChangeReview({
  session,
  insert,
}: {
  session: AgentSession;
  insert: (text: string) => void;
}) {
  const [rows, setRows] = useState<WorkspaceGitHunk[]>([]),
    [busy, setBusy] = useState(false),
    [split, setSplit] = useState(false),
    [error, warn] = useState(""),
    [comments, annotate] = useState<Record<string, string>>({}),
    [seen, review] = useState<string[]>([]),
    [title, setTitle] = useState("");
  const tests = latestTurnOutcome(session)?.tests ?? [];
  const fetchRows = useCallback(async () => {
    return (await api.workspaceGitHunks(session.id)).items;
  }, [session.id]);
  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    warn("");
    try {
      await action();
    } catch (e) {
      warn(String(e));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    let active = true;
    void fetchRows()
      .then((data) => {
        if (active) setRows(data);
      })
      .catch((e) => {
        if (active) warn(String(e));
      });
    return () => {
      active = false;
    };
  }, [fetchRows]);
  const staged = rows.filter((h) => h.staged);
  const remarks = rows
    .filter((h) => comments[h.patch]?.trim())
    .map((h) => h.path + " · " + h.header + "\n" + comments[h.patch])
    .join("\n\n");
  async function update(h: WorkspaceGitHunk, discard = false) {
    if (
      discard &&
      !(await askConfirm({
        title: "Reverse hunk in " + h.path + "?",
        body: "This removes the displayed unstaged changes from the saved file. Check for unsaved edits first.",
        confirmLabel: "Reverse hunk",
        danger: true,
      }))
    )
      return;
    if (!(await fetchRows()).some((v) => v.staged === h.staged && v.patch === h.patch))
      throw Error("The diff changed. Refresh before continuing.");
    await api.workspaceGitHunk(session.id, h.patch, h.staged, undefined, discard);
    setRows(await fetchRows());
  }
  async function commit() {
    const paths = [...new Set(staged.map((h) => h.path))];
    if (
      !(await askConfirm({
        title: "Commit the staged changes?",
        body: title + "\n\n" + paths.join("\n"),
        confirmLabel: "Commit",
      }))
    )
      return;
    const git = await api.workspaceGit(session.id);
    if (git.files.some((f) => f.staged && !paths.includes(f.path)))
      throw Error("Additional staged files need review in Source Control.");
    const fresh = (await fetchRows()).filter((h) => h.staged);
    if (JSON.stringify(fresh) !== JSON.stringify(staged))
      throw Error("Staged changes have moved. Refresh and review again.");
    await api.workspaceGitCommit(session.id, title);
    setTitle("");
    setRows(await fetchRows());
  }
  return (
    <div className="review-list">
      <div className="desk-row">
        <strong>
          {rows.filter((r) => seen.includes(r.patch)).length}/{rows.length} reviewed
        </strong>
        <button disabled={busy} onClick={() => void run(async () => setRows(await fetchRows()))}>
          Refresh
        </button>
        <button aria-pressed={split} onClick={() => setSplit(!split)}>
          {split ? "Unified" : "Side by side"}
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {!rows.length && (
        <small>
          No tracked text hunks loaded. Check Source Control for untracked or binary files.
        </small>
      )}
      {rows.map((h) => (
        <article className="desk-card" key={h.path + h.staged + h.header}>
          <label>
            <input
              type="checkbox"
              checked={seen.includes(h.patch)}
              onChange={(e) =>
                review(e.target.checked ? [...seen, h.patch] : seen.filter((v) => v !== h.patch))
              }
            />
            {h.path} · {h.staged ? "Staged" : "Unstaged"}
          </label>
          <small>{h.header}</small>
          <div
            className="review-diff"
            draggable
            onDragStart={(e) =>
              e.dataTransfer.setData(
                "application/x-locus-context",
                "[Review] " + h.path + "\n" + h.patch,
              )
            }
          >
            {(split ? ["add", "del"] : ["none"]).map((exclude) => (
              <pre key={exclude} tabIndex={0}>
                {h.lines
                  .filter((l) => l.kind !== exclude)
                  .map((l, i) => (
                    <span data-kind={l.kind} key={i}>
                      {l.kind === "add" ? "+" : l.kind === "del" ? "−" : " "}
                      {l.text}
                      {"\n"}
                    </span>
                  ))}
              </pre>
            ))}
          </div>
          <div className="desk-row">
            <button disabled={busy} onClick={() => void run(() => update(h))}>
              {h.staged ? "Unstage" : "Accept & stage"}
            </button>
            <button
              onClick={() =>
                insert(
                  "Explain this change in plain language, including risks.\n" +
                    h.path +
                    "\n" +
                    h.patch,
                )
              }
            >
              Explain change
            </button>
            {!h.staged && (
              <button disabled={busy} onClick={() => void run(() => update(h, true))}>
                Reject hunk
              </button>
            )}
            <button
              onClick={() =>
                insert("Revise this change. " + (comments[h.patch] ?? "") + "\n" + h.patch)
              }
            >
              Ask for revision
            </button>
          </div>
          <textarea
            aria-label={"Comment on " + h.path}
            placeholder="Review comment"
            value={comments[h.patch] ?? ""}
            onChange={(e) => annotate({ ...comments, [h.patch]: e.target.value })}
          />
        </article>
      ))}
      <div className="desk-row">
        <button
          disabled={!remarks}
          onClick={() => insert("Address my review comments.\n" + remarks)}
        >
          Request changes
        </button>
        <button
          onClick={() =>
            insert(
              "Identify and run affected tests. Report exact results.\n" +
                tests.map((t) => t.command).join("\n"),
            )
          }
        >
          Draft test run
        </button>
      </div>
      {staged.length > 0 && (
        <>
          <small>Commits include all staged changes, including earlier edits.</small>
          <input
            aria-label="Commit message"
            placeholder="Commit message"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
          <div className="desk-row">
            <button
              onClick={() =>
                setTitle(
                  "Update " + [...new Set(staged.map((h) => h.path))].join(", ").slice(0, 100),
                )
              }
            >
              Suggest message
            </button>
            <button
              disabled={busy || !title.trim() || staged.some((h) => !seen.includes(h.patch))}
              onClick={() => void run(commit)}
            >
              Commit reviewed hunks
            </button>
          </div>
        </>
      )}
      <button
        onClick={() =>
          insert(
            "Prepare a PR summary and verification checklist for the reviewed changes. Wait for confirmation before publishing.\n" +
              [...new Set(rows.filter((h) => seen.includes(h.patch)).map((h) => h.path))].join(
                "\n",
              ),
          )
        }
      >
        Prepare PR draft
      </button>
    </div>
  );
}
