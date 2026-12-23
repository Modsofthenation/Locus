import {
  GAME_CONTENT_FILES,
  applyGameContentEdits,
  editableEnemies,
  nextContentId,
  parseGameDeckFile,
  parseGameRoomsFile,
  parseGameWavesFile,
  resizeRoomTiles,
  type GameContentEdit,
  type GameContentKind,
  type GameControlSupport,
  type GameEnemyEdit,
  type GameFiles,
} from "@locus/shared";
import { useMemo, useState, type ReactNode } from "react";
import { actionError } from "@/lib/actionError";
import { api } from "@/lib/api";
import { RoomEditor } from "./RoomEditor";

type RawRow = Record<string, unknown> & { id?: unknown };
type Play = "room" | "wave" | "card";

const KINDS: Array<{ kind: GameContentKind; play: Play; title: string }> = [
  { kind: "rooms", play: "room", title: "Rooms" },
  { kind: "waves", play: "wave", title: "Waves" },
  { kind: "deck", play: "card", title: "Cards" },
];

/** A content file with the unsaved edits on top. Undefined when it cannot be read. */
function preview(content: string | undefined, kind: GameContentKind, edits: GameContentEdit[]) {
  if (!content) return undefined;
  try {
    const raw = JSON.parse(applyGameContentEdits(content, kind, edits)) as Record<string, RawRow[]>;
    return {
      raw: (raw[kind === "deck" ? "cards" : kind] ?? []).filter(Boolean),
      rooms: kind === "rooms" ? (parseGameRoomsFile(raw)?.rooms ?? []) : [],
      waves: kind === "waves" ? (parseGameWavesFile(raw)?.waves ?? []) : [],
      cards: kind === "deck" ? (parseGameDeckFile(raw)?.cards ?? []) : [],
    };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Could not read the file" };
  }
}

/** A new wall-edged room the size of the others. */
function emptyRoom(width: number, height: number): string[][] {
  return resizeRoomTiles([], width, height).map((line, y, all) =>
    line.map((cell, x) =>
      y === 0 || x === 0 || y === all.length - 1 || x === line.length - 1 ? "#" : cell,
    ),
  );
}

/**
 * Edits rooms, waves and cards. Only the operator's changes are kept here; saving puts them on
 * top of the file as it is on disk, so an agent's edits are not overwritten.
 */
export function GameContentDesk(props: {
  sessionId: string;
  files?: GameFiles;
  support?: GameControlSupport;
  onStart: (kind: Play, id: string) => void;
  onSaved: () => void;
}) {
  const [edits, setEdits] = useState<GameContentEdit[]>([]);
  const [openRoom, setOpenRoom] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { files, support } = props;
  const views = useMemo(
    () =>
      Object.fromEntries(
        KINDS.map(({ kind }) => [
          kind,
          support?.content.includes(kind)
            ? preview(files?.[GAME_CONTENT_FILES[kind]], kind, edits)
            : undefined,
        ]),
      ) as Record<GameContentKind, ReturnType<typeof preview>>,
    [files, support, edits],
  );

  /** Typing in one field is one edit, however many keys it takes. */
  function set(kind: GameContentKind, id: string, field: string, value: unknown) {
    const next: GameContentEdit = { op: "set", kind, id, field, value };
    setEdits((current) => {
      const at = current.findIndex(
        (row) => row.op === "set" && row.kind === kind && row.id === id && row.field === field,
      );
      return at < 0 ? [...current, next] : current.map((row, i) => (i === at ? next : row));
    });
  }

  /** What is in the box, which can be empty while the file falls back to something else. */
  function shown(kind: GameContentKind, id: string, field: string, value: unknown): string {
    const pending = edits.find(
      (row) => row.op === "set" && row.kind === kind && row.id === id && row.field === field,
    );
    return String((pending?.op === "set" ? pending.value : value) ?? "");
  }

  function add(kind: GameContentKind, row: Record<string, unknown>, ids: string[]) {
    const id = nextContentId(kind, ids);
    setEdits((current) => [...current, { op: "add", kind, id, row }]);
    if (kind === "rooms") setOpenRoom(id);
  }

  function remove(kind: GameContentKind, id: string) {
    setEdits((current) => {
      const added = current.some((row) => row.op === "add" && row.kind === kind && row.id === id);
      const rest = current.filter((row) => row.kind !== kind || row.id !== id);
      // Doors other rooms were given to this one close with it.
      return added && kind !== "rooms"
        ? rest
        : [...(added ? current : rest), { op: "remove", kind, id }];
    });
  }

  async function save() {
    setSaving(true);
    setError(null);
    const kinds = [...new Set(edits.map((row) => row.kind))];
    try {
      const writes: Array<[string, string]> = [];
      for (const kind of kinds) {
        const path = GAME_CONTENT_FILES[kind];
        const file = await api.workspaceFile(props.sessionId, path);
        writes.push([path, applyGameContentEdits(file.content, kind, edits)]);
      }
      for (const [path, content] of writes) {
        await api.saveWorkspaceFile(props.sessionId, path, content);
      }
      setEdits([]);
      props.onSaved();
    } catch (err) {
      setError(actionError(err, "Could not save the content"));
    } finally {
      setSaving(false);
    }
  }

  if (!files) return null;
  const used = KINDS.filter(({ kind }) => views[kind]);
  if (!used.length) {
    return (
      <p className="game-controls">This game does not load rooms, waves or cards from a file.</p>
    );
  }

  function text(kind: GameContentKind, id: string, field: string, value: unknown, label: string) {
    return (
      <input
        aria-label={`${label} ${id} ${field}`}
        value={shown(kind, id, field, value)}
        placeholder={field}
        onChange={(event) => set(kind, id, field, event.target.value)}
      />
    );
  }

  function number(input: {
    label: string;
    value: string | number;
    placeholder: string;
    min?: number;
    step?: number;
    onChange: (value: number | undefined) => void;
  }) {
    return (
      <input
        type="number"
        className="game-room-short"
        aria-label={input.label}
        title={input.placeholder}
        placeholder={input.placeholder}
        min={input.min ?? 0}
        step={input.step}
        value={input.value}
        onChange={(event) => {
          const n = Number(event.target.value);
          input.onChange(
            event.target.value === "" || !Number.isFinite(n)
              ? undefined
              : Math.max(input.min ?? 0, n),
          );
        }}
      />
    );
  }

  function row(input: {
    kind: GameContentKind;
    play: Play;
    id: string;
    at: number;
    raw: RawRow[];
    children: ReactNode;
    more?: ReactNode;
  }) {
    const { kind, play, id, at, raw } = input;
    const move = (by: -1 | 1) => setEdits((current) => [...current, { op: "move", kind, id, by }]);
    return (
      <li key={id}>
        <div className="control-cluster">
          <span className="game-desk-id">{id}</span>
          {input.children}
          <button
            type="button"
            className="btn small ghost"
            aria-label={`Move ${play} ${id} up`}
            disabled={at === 0}
            onClick={() => move(-1)}
          >
            ↑
          </button>
          <button
            type="button"
            className="btn small ghost"
            aria-label={`Move ${play} ${id} down`}
            disabled={at === raw.length - 1}
            onClick={() => move(1)}
          >
            ↓
          </button>
          <button
            type="button"
            className="btn small ghost"
            aria-label={`Duplicate ${play} ${id}`}
            onClick={() => {
              const { id: _id, ...copy } = raw.find((item) => item.id === id) ?? {};
              add(
                kind,
                copy,
                raw.map((item) => String(item.id)),
              );
            }}
          >
            Duplicate
          </button>
          <button
            type="button"
            className="btn small ghost"
            aria-label={`Remove ${play} ${id}`}
            onClick={() => remove(kind, id)}
          >
            Remove
          </button>
          {support?.start ? (
            <button
              type="button"
              className="btn small ghost"
              onClick={() => props.onStart(play, id)}
            >
              Play {play}
            </button>
          ) : null}
        </div>
        {input.more}
      </li>
    );
  }

  function enemies(id: string, before: unknown) {
    const pending = edits.find(
      (item) =>
        item.op === "set" && item.kind === "waves" && item.id === id && item.field === "enemies",
    );
    const list =
      pending?.op === "set" ? (pending.value as GameEnemyEdit[]) : editableEnemies(before);
    const change = (next: GameEnemyEdit[]) => set("waves", id, "enemies", next);
    const patch = (at: number, next: Partial<GameEnemyEdit>) =>
      change(list.map((enemy, i) => (i === at ? { ...enemy, ...next } : enemy)));
    return (
      <div className="game-desk-enemies">
        {list.map((enemy, at) => {
          const label = `Wave ${id} enemy ${at + 1}`;
          return (
            <div key={at} className="control-cluster">
              <input
                aria-label={`${label} kind`}
                value={enemy.kind}
                placeholder="kind"
                onChange={(event) => patch(at, { kind: event.target.value })}
              />
              {number({
                label: `${label} count`,
                placeholder: "count",
                min: 1,
                value: enemy.count,
                onChange: (count) => patch(at, { count: Math.round(count ?? 1) }),
              })}
              {number({
                label: `${label} hp`,
                placeholder: "hp",
                min: 1,
                value: enemy.hp ?? "",
                onChange: (hp) => patch(at, { hp }),
              })}
              <button
                type="button"
                className="btn small ghost"
                aria-label={`Remove ${label.toLowerCase()}`}
                onClick={() => change(list.filter((_, i) => i !== at))}
              >
                Remove
              </button>
            </div>
          );
        })}
        <button
          type="button"
          className="btn small ghost"
          onClick={() => change([...list, { kind: list.at(-1)?.kind ?? "enemy", count: 1 }])}
        >
          Add enemy
        </button>
      </div>
    );
  }

  return (
    <div className="game-desk" role="group" aria-label="Content desk">
      {used.map(({ kind, play, title }) => {
        const view = views[kind]!;
        if ("error" in view) {
          return (
            <p key={kind} role="alert">
              {title}: {view.error}
            </p>
          );
        }
        const { raw, rooms, waves, cards } = view;
        const ids = raw.map((item) => String(item.id));
        const palette = [
          ...new Set(["#", ".", ...rooms.flatMap((room) => room.tiles?.flat() ?? [])]),
        ];
        const size = rooms.find((room) => room.tiles?.length)?.tiles;
        return (
          <section key={kind} aria-label={title}>
            <h4>{title}</h4>
            <ul>
              {rooms.map((room, at) =>
                row({
                  kind,
                  play,
                  id: room.id,
                  at,
                  raw,
                  children: (
                    <>
                      {text(kind, room.id, "title", room.title, "Room")}
                      {text(kind, room.id, "threat", room.threat, "Room")}
                      <button
                        type="button"
                        className={`btn small ghost ${openRoom === room.id ? "on" : ""}`}
                        aria-expanded={openRoom === room.id}
                        aria-label={`Edit layout of room ${room.id}`}
                        onClick={() => setOpenRoom(openRoom === room.id ? null : room.id)}
                      >
                        Layout
                      </button>
                    </>
                  ),
                  more:
                    openRoom === room.id ? (
                      <RoomEditor
                        room={room}
                        rooms={rooms}
                        palette={palette}
                        onSet={(field, value) => set(kind, room.id, field, value)}
                      />
                    ) : null,
                }),
              )}
              {waves.map((wave, at) =>
                row({
                  kind,
                  play,
                  id: wave.id,
                  at,
                  raw,
                  children: number({
                    label: `Wave ${wave.id} delay in milliseconds`,
                    placeholder: "delay ms",
                    step: 500,
                    value: shown(kind, wave.id, "delayMs", wave.delayMs),
                    onChange: (value) => set(kind, wave.id, "delayMs", value),
                  }),
                  more: enemies(wave.id, raw.find((item) => item.id === wave.id)?.enemies),
                }),
              )}
              {cards.map((card, at) =>
                row({
                  kind,
                  play,
                  id: card.id,
                  at,
                  raw,
                  children: (
                    <>
                      {text(kind, card.id, "title", card.title, "Card")}
                      {number({
                        label: `Card ${card.id} cost`,
                        placeholder: "cost",
                        value: shown(kind, card.id, "cost", card.cost),
                        onChange: (value) => set(kind, card.id, "cost", value),
                      })}
                      {text(kind, card.id, "type", card.type, "Card")}
                      {text(kind, card.id, "text", card.text, "Card")}
                    </>
                  ),
                }),
              )}
            </ul>
            <button
              type="button"
              className="btn small ghost"
              onClick={() =>
                add(
                  kind,
                  kind === "rooms"
                    ? {
                        title: "New room",
                        tiles: emptyRoom(size?.[0]?.length ?? 9, size?.length ?? 7),
                      }
                    : kind === "waves"
                      ? { enemies: [{ kind: waves.at(-1)?.enemies[0]?.kind ?? "enemy", count: 1 }] }
                      : { title: "New card", cost: 1, type: cards.at(-1)?.type },
                  ids,
                )
              }
            >
              Add {play}
            </button>
          </section>
        );
      })}
      <div className="control-cluster">
        <button
          type="button"
          className="btn small"
          disabled={saving || !edits.length}
          onClick={() => void save()}
        >
          {saving ? "Saving…" : "Save content"}
        </button>
        {edits.length ? (
          <button
            type="button"
            className="btn small ghost"
            disabled={saving}
            onClick={() => {
              setEdits([]);
              setError(null);
            }}
          >
            Discard changes
          </button>
        ) : null}
        {error ? <span role="alert">{error}</span> : null}
      </div>
    </div>
  );
}
