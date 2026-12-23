import { ASSET_LIVE_VARIANT_ID, type AgentSession } from "@locus/shared";
import { useState } from "react";

type Build = NonNullable<AgentSession["designVariants"]>[number];

/** Pinned versions of the game: play, rename, delete. */
export function GameBuilds(props: {
  session: AgentSession;
  ready: boolean;
  activeId?: string;
  onPin: (name: string) => Promise<void>;
  onPlay: (id: string) => Promise<void>;
  onRename: (id: string, name: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const builds = props.session.designVariants ?? [];
  const loaded = props.session.activeVariantId;

  async function during(action: () => Promise<void>) {
    setBusy(true);
    try {
      await action();
    } finally {
      setBusy(false);
    }
  }

  function keepReason(row: Build): string | undefined {
    if (row.id === loaded) return "This build is on the canvas. Play another one first.";
    // While a pinned build is on the canvas, this is the only copy of the working version.
    if (row.id === ASSET_LIVE_VARIANT_ID && loaded) {
      return "This is your working version. Play it before deleting it.";
    }
    return undefined;
  }

  return (
    <>
      <div className="control-cluster" role="group" aria-label="Playable builds">
        <input
          aria-label="Build name"
          value={name}
          placeholder="Build name"
          onChange={(event) => setName(event.target.value)}
        />
        <button
          type="button"
          className="btn small"
          disabled={!props.ready || busy}
          onClick={() =>
            void during(async () => {
              await props.onPin(name.trim() || "Build");
              setName("");
            })
          }
        >
          Pin build
        </button>
      </div>
      {builds.length ? (
        <ul className="game-moments" aria-label="Pinned builds">
          {builds.map((row) => {
            const keep = keepReason(row);
            const editing = renaming?.id === row.id ? renaming : null;
            return (
              <li key={row.id}>
                {editing ? (
                  <form
                    onSubmit={(event) => {
                      event.preventDefault();
                      const next = editing.name.trim();
                      setRenaming(null);
                      if (next && next !== row.name) {
                        void during(() => props.onRename(row.id, next));
                      }
                    }}
                  >
                    <input
                      aria-label={`New name for ${row.name}`}
                      autoFocus
                      value={editing.name}
                      onChange={(event) => setRenaming({ id: row.id, name: event.target.value })}
                      onKeyDown={(event) => {
                        if (event.key === "Escape") setRenaming(null);
                      }}
                    />
                    <button type="submit" className="btn small">
                      Save
                    </button>
                  </form>
                ) : (
                  <span>{row.name}</span>
                )}
                <button
                  type="button"
                  className={`btn small ghost ${props.activeId === row.id ? "on" : ""}`}
                  disabled={busy}
                  onClick={() => void during(() => props.onPlay(row.id))}
                >
                  Play {row.name}
                </button>
                <button
                  type="button"
                  className="btn small ghost"
                  aria-label={`Rename ${row.name}`}
                  disabled={busy}
                  onClick={() => setRenaming({ id: row.id, name: row.name })}
                >
                  Rename
                </button>
                <button
                  type="button"
                  className="btn small ghost"
                  aria-label={`Delete ${row.name}`}
                  disabled={busy || Boolean(keep)}
                  title={keep}
                  onClick={() => {
                    if (!window.confirm(`Delete the build "${row.name}"? This cannot be undone.`))
                      return;
                    void during(() => props.onDelete(row.id));
                  }}
                >
                  Delete
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="meta">Pin a build to keep a version you can go back to.</p>
      )}
    </>
  );
}
