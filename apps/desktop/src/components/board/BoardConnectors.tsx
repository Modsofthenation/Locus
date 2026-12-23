import { boardConnectorShape, type BoardObject } from "@locus/shared";
import { memo, useMemo } from "react";

export const BoardConnectors = memo(function BoardConnectors(props: {
  objects: BoardObject[];
  selected: string[];
}) {
  const byId = useMemo(() => new Map(props.objects.map((row) => [row.id, row])), [props.objects]);
  return (
    <>
      {props.objects.map((obj) => {
        if (obj.type !== "connector") return null;
        const from = byId.get(obj.fromId ?? "");
        const to = byId.get(obj.toId ?? "");
        if (!from || !to) return null;
        const shape = boardConnectorShape(from, to, obj);
        const width = (obj.label?.length ?? 0) * 7 + 14;
        return (
          <g
            key={obj.id}
            className={`board-wire color-${obj.color ?? "none"}${props.selected.includes(obj.id) ? " selected" : ""}${obj.dashed ? " dashed" : ""}`}
          >
            <path className="board-wire-line" d={shape.d} />
            {shape.heads.map((d) => (
              <path key={d} className="board-wire-head" d={d} />
            ))}
            {obj.label ? (
              <>
                <rect
                  className="board-wire-tag"
                  x={shape.mid.x - width / 2}
                  y={shape.mid.y - 11}
                  width={width}
                  height={22}
                  rx={6}
                />
                <text x={shape.mid.x} y={shape.mid.y + 4} textAnchor="middle">
                  {obj.label}
                </text>
              </>
            ) : null}
          </g>
        );
      })}
    </>
  );
});
