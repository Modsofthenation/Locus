import { MAX_ROOM_SIZE, resizeRoomTiles, type GameRoom } from "@locus/shared";
import { useRef, useState } from "react";
import { Select } from "@/components/layout/Select";

const DIRECTIONS = ["north", "east", "south", "west"];
const SPAWN = "spawn";
const ARROWS: Record<string, [number, number]> = {
  ArrowUp: [0, -1],
  ArrowRight: [1, 0],
  ArrowDown: [0, 1],
  ArrowLeft: [-1, 0],
};

/** Paint a room's tiles, place the player, and connect it to other rooms. */
export function RoomEditor(props: {
  room: GameRoom;
  rooms: GameRoom[];
  /** Tiles used anywhere in the game. */
  palette: string[];
  onSet: (field: string, value: unknown) => void;
}) {
  const { room, onSet } = props;
  const tiles = room.tiles ?? [];
  const width = Math.max(0, ...tiles.map((line) => line.length));
  const [brush, setBrush] = useState(props.palette[0] ?? "#");
  const [custom, setCustom] = useState("");
  const [cursor, setCursor] = useState({ x: 0, y: 0 });
  const [items, setItems] = useState(room.items?.join(", ") ?? "");
  const gridRef = useRef<HTMLDivElement>(null);
  /* A fast drag paints several cells before React renders the first one. */
  const latest = useRef(tiles);
  latest.current = tiles;

  function paint(x: number, y: number) {
    if (brush === SPAWN) {
      onSet("spawn", [x, y]);
      return;
    }
    if (latest.current[y]?.[x] === brush) return;
    const next = resizeRoomTiles(latest.current, width, latest.current.length);
    next[y]![x] = brush;
    latest.current = next;
    onSet("tiles", next);
  }

  function resize(nextWidth: number, nextHeight: number) {
    const next = resizeRoomTiles(tiles, nextWidth, nextHeight);
    onSet("tiles", next);
    const [x, y] = room.spawn ?? [0, 0];
    if (room.spawn && (y >= next.length || x >= next[0]!.length)) {
      onSet("spawn", [Math.min(x, next[0]!.length - 1), Math.min(y, next.length - 1)]);
    }
  }

  const brushes =
    custom && !props.palette.includes(custom) ? [custom, ...props.palette] : props.palette;
  const directions = [...new Set([...DIRECTIONS, ...Object.keys(room.exits ?? {})])];

  return (
    <div className="game-room" role="group" aria-label={`Room ${room.id} layout`}>
      {tiles.length ? (
        <>
          <div className="control-cluster" role="group" aria-label="Tile to paint">
            {brushes.map((tile) => (
              <button
                key={tile}
                type="button"
                className={`btn small ghost ${brush === tile ? "on" : ""}`}
                aria-pressed={brush === tile}
                onClick={() => setBrush(tile)}
              >
                {tile === " " ? "space" : tile}
              </button>
            ))}
            <input
              aria-label="New tile"
              className="game-room-short"
              value={custom}
              placeholder="New"
              onChange={(event) => {
                setCustom(event.target.value);
                if (event.target.value) setBrush(event.target.value);
              }}
            />
            <button
              type="button"
              className={`btn small ghost ${brush === SPAWN ? "on" : ""}`}
              aria-pressed={brush === SPAWN}
              title="Click a tile to choose where the player starts"
              onClick={() => setBrush(SPAWN)}
            >
              Player start
            </button>
          </div>
          <div
            ref={gridRef}
            className="game-room-grid"
            role="group"
            aria-label="Tiles"
            style={{ gridTemplateColumns: `repeat(${width}, 24px)` }}
            onKeyDown={(event) => {
              const step = ARROWS[event.key];
              if (!step) return;
              event.preventDefault();
              event.stopPropagation();
              const x = Math.min(width - 1, Math.max(0, cursor.x + step[0]));
              const y = Math.min(tiles.length - 1, Math.max(0, cursor.y + step[1]));
              setCursor({ x, y });
              gridRef.current?.querySelectorAll<HTMLElement>("button")[y * width + x]?.focus();
            }}
          >
            {tiles.flatMap((_, y) =>
              Array.from({ length: width }, (__, x) => {
                const tile = tiles[y]?.[x] ?? ".";
                const start = room.spawn?.[0] === x && room.spawn[1] === y;
                return (
                  <button
                    key={`${x},${y}`}
                    type="button"
                    className={`game-room-cell${start ? " is-start" : ""}`}
                    data-tile={tile}
                    tabIndex={
                      Math.min(cursor.x, width - 1) === x &&
                      Math.min(cursor.y, tiles.length - 1) === y
                        ? 0
                        : -1
                    }
                    aria-label={`Row ${y + 1}, column ${x + 1}: ${tile}${start ? ", player start" : ""}`}
                    onFocus={() => setCursor({ x, y })}
                    onPointerDown={(event) => {
                      // Touch keeps the pointer on the first cell unless it is released.
                      if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
                        event.currentTarget.releasePointerCapture(event.pointerId);
                      }
                      if (event.button === 0) paint(x, y);
                    }}
                    onPointerEnter={(event) => {
                      if (event.buttons === 1) paint(x, y);
                    }}
                    onClick={() => paint(x, y)}
                  >
                    {tile === "." ? "" : tile}
                  </button>
                );
              }),
            )}
          </div>
          <div className="control-cluster" role="group" aria-label="Room size">
            {(["Width", "Height"] as const).map((side) => (
              <label key={side}>
                {side}
                <input
                  type="number"
                  className="game-room-short"
                  min={1}
                  max={MAX_ROOM_SIZE}
                  value={side === "Width" ? width : tiles.length}
                  onChange={(event) => {
                    const n = Number(event.target.value);
                    if (!n) return;
                    if (side === "Width") resize(n, tiles.length);
                    else resize(width, n);
                  }}
                />
              </label>
            ))}
          </div>
        </>
      ) : (
        <button type="button" className="btn small" onClick={() => resize(9, 7)}>
          Add tiles
        </button>
      )}
      <div className="control-cluster" role="group" aria-label="Exits">
        {directions.map((direction) => (
          <label key={direction}>
            {direction}
            <Select
              compact
              ariaLabel={`Exit ${direction}`}
              value={(room.exits as Record<string, string> | undefined)?.[direction] ?? ""}
              options={[
                { value: "", label: "No exit" },
                ...props.rooms
                  .filter((row) => row.id !== room.id)
                  .map((row) => ({ value: row.id, label: row.title || row.id })),
              ]}
              onChange={(value) => {
                const exits: Record<string, string> = { ...room.exits };
                if (value) exits[direction] = value;
                else delete exits[direction];
                onSet("exits", exits);
              }}
            />
          </label>
        ))}
      </div>
      <label className="control-cluster">
        Items
        <input
          aria-label={`Room ${room.id} items`}
          value={items}
          placeholder="key, potion"
          onChange={(event) => {
            setItems(event.target.value);
            onSet(
              "items",
              event.target.value
                .split(",")
                .map((item) => item.trim())
                .filter(Boolean),
            );
          }}
        />
      </label>
    </div>
  );
}
