import {
  BOARD_STARTER_META,
  boardStarterObjects,
  type BoardDocument,
  type BoardStarter,
} from "@locus/shared";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "@/lib/api";
import { resolveAgentDefaults } from "@/lib/lastAgent";
import { useStore } from "@/state/store";
import { EmptyHero } from "@/components/layout/EmptyHero";
import { IconReturn } from "@/components/layout/Icons";
import { BOARD_THEMED, boardSvg } from "./boardSvg";

export function BoardEmpty() {
  const { state, dispatch } = useStore();
  const [prompt, setPrompt] = useState("");
  const file = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    resolveAgentDefaults(state.config, "ubuntu");
  }, [state.config]);

  async function open(make: () => Promise<BoardDocument>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const board = await make();
      dispatch({ type: "board", board });
      dispatch({ type: "selectBoard", id: board.id });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create board");
    } finally {
      setBusy(false);
    }
  }

  function create(starter: BoardStarter) {
    void open(() => api.createBoard({ starter, prompt: prompt.trim() || undefined }));
  }

  function importFile(source: File) {
    void open(async () => {
      let raw: Partial<BoardDocument>;
      try {
        raw = JSON.parse(await source.text()) as Partial<BoardDocument>;
      } catch {
        throw new Error("That file is not a board export. Choose a board's JSON export.");
      }
      if (!Array.isArray(raw?.objects)) {
        throw new Error("That file is not a board export. Choose a board's JSON export.");
      }
      return api.createBoard({ title: raw.title, objects: raw.objects });
    });
  }

  return (
    <div className="empty design-start board-start">
      <div className="empty-card">
        <EmptyHero
          title="Create a board"
          lead="Map ideas and tasks on a canvas with sticky notes, diagrams, and cards."
        />
        <div className="design-start-layout">
          <form
            className="design-start-prompt"
            onSubmit={(event) => {
              event.preventDefault();
              create("blank");
            }}
          >
            <div className="empty-composer">
              <textarea
                value={prompt}
                onChange={(event) => setPrompt(event.target.value)}
                aria-label="What would you like to map?"
                placeholder="Describe what you want to map, or choose a template…"
                rows={3}
              />
              <div className="empty-composer-bar">
                <button
                  className="btn primary small composer-send"
                  type="submit"
                  disabled={busy}
                  title="Create board"
                  aria-label={busy ? "Creating…" : "Create board"}
                >
                  {/* Submit reads like every other composer's Send; "New board" is the sidebar's. */}
                  <span className="composer-send-label">{busy ? "Creating…" : "Create"}</span>
                  <IconReturn />
                </button>
              </div>
            </div>
            {error ? <p className="error-text">{error}</p> : null}
          </form>
          <div className="design-start-from">
            <div className="board-start-label">
              <p className="design-start-from-label">Or start from a template</p>
              <button
                type="button"
                className="btn small"
                disabled={busy}
                onClick={() => file.current?.click()}
              >
                Import board
              </button>
              <input
                ref={file}
                type="file"
                accept="application/json,.json"
                hidden
                aria-label="Board export file"
                onChange={(event) => {
                  const picked = event.target.files?.[0];
                  event.target.value = "";
                  if (picked) importFile(picked);
                }}
              />
            </div>
            <div className="board-templates" role="group" aria-label="Board starters">
              {BOARD_STARTER_META.map((row) => (
                <button
                  key={row.id}
                  type="button"
                  className="board-template"
                  disabled={busy}
                  onClick={() => create(row.id)}
                >
                  <TemplateArt starter={row.id} />
                  <strong>{row.title}</strong>
                  <span>{row.blurb}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function TemplateArt({ starter }: { starter: BoardStarter }) {
  const svg = useMemo(() => {
    const objects = boardStarterObjects(starter);
    return objects.length ? boardSvg({ objects }, { ink: BOARD_THEMED, pad: 24 }).svg : "";
  }, [starter]);
  return (
    <span
      className="board-template-art"
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}
