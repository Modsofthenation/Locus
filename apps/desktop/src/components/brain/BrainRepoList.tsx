import { useState } from "react";
import { brainIndexedRepoLabel, type BrainDocument, type BrainRepoFreshness } from "@locus/shared";
import { IconFolder } from "@/components/layout/Icons";
import { MenuItem, OverflowMenu } from "@/components/layout/OverflowMenu";
import { HostFolderPicker } from "@/components/workspace/HostFolderField";
import { api } from "@/lib/api";
import { askAlert, askConfirm } from "@/lib/dialog";
import { formatAgo } from "@/lib/timeAgo";
import { useBrainRepo } from "@/lib/useBrainRepo";
import { useStore } from "@/state/store";
import "./brain.css";

function repoState(row: BrainRepoFreshness): { text: string; warn: boolean } {
  if (row.state === "missing") return { text: "Folder is gone", warn: true };
  if (row.state === "outdated") return { text: "Re-index to update", warn: true };
  if (row.state === "changed") return { text: "Repo changed since", warn: true };
  const partly = row.truncated ? " · partly" : "";
  return { text: `Indexed ${formatAgo(row.indexedAt)}${partly}`, warn: Boolean(row.truncated) };
}

/** Brain's sidebar: the indexed repos, how fresh each one is, and a way to add more. */
export function BrainRepoList() {
  const { state, dispatch } = useStore();
  const [picked, pick] = useBrainRepo();
  const [busy, setBusy] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const repos: BrainRepoFreshness[] = state.brainRepos ?? [];

  async function run(key: string, call: () => Promise<BrainDocument>): Promise<void> {
    setBusy(key);
    try {
      dispatch({ type: "brain", brain: await call() });
    } catch (err) {
      await askAlert({
        title: "Brain",
        body: err instanceof Error ? err.message : "That did not work",
      });
    } finally {
      setBusy(null);
    }
  }

  const reindex = (row: BrainRepoFreshness) =>
    void run(row.key, () => api.brainBuild({ repo: row.path ?? row.url }));

  async function remove(row: BrainRepoFreshness): Promise<void> {
    const ok = await askConfirm({
      title: `Remove ${brainIndexedRepoLabel(row)} from Brain?`,
      body: "Agents stop getting its packages and routes. Its memories and the repo itself stay.",
      confirmLabel: "Remove",
      danger: true,
    });
    if (!ok) return;
    if (picked === row.key) pick(null);
    await run(row.key, () => api.brainRemoveRepo(row.key));
  }

  return (
    <div className="session-list brain-repo-list" data-testid="brain-repo-list">
      <button
        type="button"
        className={`session-item${picked === null ? " active" : ""}`}
        aria-current={picked === null || undefined}
        onClick={() => pick(null)}
      >
        <span className="brain-repo-text">
          <span className="title">All repos</span>
          <span className="meta">
            {state.brain?.memoryCount ?? 0} {state.brain?.memoryCount === 1 ? "memory" : "memories"}
          </span>
        </span>
      </button>
      {repos.map((row) => {
        const { key } = row;
        const note = repoState(row);
        return (
          <div key={key} className={`session-item brain-repo${picked === key ? " active" : ""}`}>
            <button
              type="button"
              className="brain-repo-text"
              title={row.path ?? row.url}
              aria-current={picked === key || undefined}
              onClick={() => pick(key)}
            >
              <span className="title">{brainIndexedRepoLabel(row)}</span>
              <span className={`meta${note.warn ? " is-warn" : ""}`}>
                {busy === key ? "Working…" : note.text}
              </span>
            </button>
            {row.path && (row.state === "changed" || row.state === "outdated") ? (
              <button
                type="button"
                className="btn small"
                disabled={busy !== null}
                onClick={() => reindex(row)}
              >
                Re-index
              </button>
            ) : null}
            <OverflowMenu
              title={`${brainIndexedRepoLabel(row)} actions`}
              align="right"
              toggleClassName="btn icon ghost"
            >
              <MenuItem
                disabled={busy !== null || !row.path || row.state === "missing"}
                onClick={() => reindex(row)}
              >
                Re-index
              </MenuItem>
              <MenuItem danger disabled={busy !== null} onClick={() => void remove(row)}>
                Remove from Brain…
              </MenuItem>
            </OverflowMenu>
          </div>
        );
      })}
      <button
        type="button"
        className="btn brain-add-repo"
        disabled={busy !== null}
        onClick={() => setPicking(true)}
      >
        <IconFolder /> <span>{busy === "add" ? "Indexing…" : "Index a folder…"}</span>
      </button>
      <HostFolderPicker
        open={picking}
        title="Index a folder"
        confirmLabel="Index"
        lead="Brain reads its packages and API routes. The code stays on this machine."
        onClose={() => setPicking(false)}
        onPick={(path) => {
          setPicking(false);
          void run("add", () => api.brainBuild({ path }));
        }}
      />
    </div>
  );
}
