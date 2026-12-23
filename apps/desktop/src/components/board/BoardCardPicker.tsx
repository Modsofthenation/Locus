import type { BoardCite, BoardCiteKind } from "@locus/shared";
import { useEffect, useMemo, useState } from "react";
import { Modal } from "@/components/layout/Modal";
import { Select } from "@/components/layout/Select";
import { api } from "@/lib/api";
import { useStore } from "@/state/store";

export function BoardCardPicker(props: { onClose: () => void; onPick: (cite: BoardCite) => void }) {
  const { state } = useStore();
  const kinds: { kind: BoardCiteKind; label: string }[] = [
    { kind: "agent", label: "Agent" },
    { kind: "design", label: "Design" },
    { kind: "pull", label: "Pull request" },
    { kind: "slack", label: "Slack" },
    { kind: "file", label: "File" },
    { kind: "automation", label: "Job" },
    { kind: "jira", label: "Jira" },
    { kind: "linear", label: "Linear" },
    { kind: "brain", label: "Brain" },
  ];
  const [kind, setKind] = useState<BoardCiteKind>("agent");
  const [custom, setCustom] = useState("");
  const [filter, setFilter] = useState("");
  const typed = ["file", "jira", "linear", "pull", "brain"].includes(kind);
  const [repoId, setRepoId] = useState(state.repos[0]?.id ?? "");
  const [pulls, setPulls] = useState<{ number: number; title: string; repoId: string }[]>([]);
  const [brainNodes, setBrainNodes] = useState<{ id: string; name: string; type?: string }[]>([]);

  useEffect(() => {
    if (kind !== "brain") {
      setBrainNodes([]);
      return;
    }
    let cancelled = false;
    void api.brain().then(
      (doc) => {
        if (!cancelled) {
          setBrainNodes(
            doc.nodes.map((row) => ({
              id: row.id,
              name: row.name,
              type: row.type,
            })),
          );
        }
      },
      () => {
        if (!cancelled) setBrainNodes([]);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [kind]);

  useEffect(() => {
    if (kind !== "pull" || !repoId) {
      setPulls([]);
      return;
    }
    let cancelled = false;
    void api.repoPulls(repoId, "open").then(
      (rows) => {
        if (!cancelled) {
          setPulls(
            rows.map((row) => ({
              repoId,
              number: row.number,
              title: `${row.title} #${row.number}`,
            })),
          );
        }
      },
      () => {
        if (!cancelled) setPulls([]);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [kind, repoId]);

  const options = useMemo(() => {
    if (kind === "agent")
      return state.sessions
        .filter(
          (row) =>
            !row.archived && row.kind !== "design" && row.kind !== "board" && row.kind !== "ide",
        )
        .map((row) => ({
          id: row.id,
          label: row.title,
          cite: { kind, sessionId: row.id, label: row.title } satisfies BoardCite,
        }));
    if (kind === "design")
      return state.sessions
        .filter((row) => row.kind === "design" && !row.archived)
        .map((row) => ({
          id: row.id,
          label: row.title,
          cite: { kind, sessionId: row.id, label: row.title } satisfies BoardCite,
        }));
    if (kind === "automation")
      return state.automations.map((row) => ({
        id: row.id,
        label: row.name,
        cite: { kind, automationId: row.id, label: row.name } satisfies BoardCite,
      }));
    if (kind === "slack")
      return state.slackConversations.map((row) => ({
        id: row.id,
        label: row.name,
        cite: { kind, channelId: row.id, label: row.name } satisfies BoardCite,
      }));
    if (kind === "pull")
      return pulls.map((row) => ({
        id: `${row.repoId}:${row.number}`,
        label: row.title,
        cite: {
          kind,
          repoId: row.repoId,
          number: row.number,
          label: row.title,
        } satisfies BoardCite,
      }));
    if (kind === "brain")
      return brainNodes.map((row) => ({
        id: row.id,
        label: row.type ? `${row.name} · ${row.type}` : row.name,
        cite: { kind, nodeId: row.id, label: row.name } satisfies BoardCite,
      }));
    if (kind === "file") return [];
    if (kind === "jira" || kind === "linear") return [];
    return [];
  }, [kind, state.sessions, state.automations, state.slackConversations, pulls, brainNodes]);

  return (
    <Modal label="Add a card" className="board-card-picker" onClose={props.onClose}>
      <h2>Add a card</h2>
      <p className="modal-lead">
        A card shows live status and opens what it points at. You can also paste a link onto the
        board.
      </p>
      <div className="board-pop-actions" role="group" aria-label="Kind of card">
        {kinds.map((row) => (
          <button
            key={row.kind}
            type="button"
            className={`btn small ${kind === row.kind ? "primary" : ""}`}
            aria-pressed={kind === row.kind}
            onClick={() => {
              setKind(row.kind);
              setCustom("");
            }}
          >
            {row.label}
          </button>
        ))}
      </div>
      {kind === "pull" && state.repos.length ? (
        <Select
          compact
          ariaLabel="Repository"
          value={repoId}
          options={state.repos.map((row) => ({ value: row.id, label: row.name }))}
          onChange={setRepoId}
        />
      ) : null}
      {options.length > 6 || filter ? (
        <input
          className="board-field"
          value={filter}
          aria-label="Filter"
          placeholder="Filter"
          onChange={(event) => setFilter(event.target.value)}
        />
      ) : null}
      {!options.length && !typed ? <p className="hint">Nothing of this kind yet.</p> : null}
      <ul className="board-card-list">
        {options
          .filter((row) => row.label.toLowerCase().includes(filter.trim().toLowerCase()))
          .slice(0, 24)
          .map((row) => (
            <li key={row.id}>
              <button type="button" onClick={() => props.onPick(row.cite)}>
                {row.label}
              </button>
            </li>
          ))}
      </ul>
      {typed ? (
        <form
          className="board-card-custom"
          onSubmit={(event) => {
            event.preventDefault();
            const value = custom.trim();
            if (!value) return;
            if (kind === "file") {
              props.onPick({ kind, path: value, label: value });
            } else if (kind === "jira" || kind === "linear") {
              props.onPick({ kind, key: value, label: value });
            } else if (kind === "brain") {
              props.onPick({ kind, nodeId: value, label: value });
            } else {
              const match = value.match(/(.+?)[#\s]+(\d+)$/);
              const repo = state.repos.find((row) => row.id === repoId) ?? state.repos[0];
              props.onPick({
                kind,
                repoId: repo?.id,
                number: match ? Number(match[2]) : Number(value) || 1,
                label: value,
              });
            }
            setCustom("");
          }}
        >
          <input
            className="board-field"
            aria-label="Key, path, or number"
            value={custom}
            onChange={(event) => setCustom(event.target.value)}
            placeholder={
              kind === "file"
                ? "src/app.ts"
                : kind === "jira"
                  ? "OPS-12"
                  : kind === "linear"
                    ? "ENG-12"
                    : kind === "brain"
                      ? "service:billing-gateway"
                      : "repo #12"
            }
          />
          <button type="submit" className="btn primary">
            Add
          </button>
        </form>
      ) : null}
      <div className="row-actions">
        <button type="button" className="btn" onClick={props.onClose}>
          Cancel
        </button>
      </div>
    </Modal>
  );
}
