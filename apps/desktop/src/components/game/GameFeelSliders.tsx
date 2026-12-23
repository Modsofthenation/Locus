import type { DesignTune, GameFeelKey } from "@locus/shared";

const LABELS: Partial<Record<GameFeelKey, string>> = { "hit-stop": "Hit-stop", fire: "Fire" };

/** Live sliders for the feel values this game reads, plus its seed. */
export function GameFeelSliders(props: {
  feel: Record<GameFeelKey, number>;
  seed: number;
  shown: Array<{ key: GameFeelKey; min: number; max: number }>;
  hidden: GameFeelKey[];
  sending: string | null;
  onTune: (patch: Partial<DesignTune>) => void;
  onWire: (keys: GameFeelKey[]) => void;
}) {
  const { feel, hidden } = props;
  return (
    <>
      {props.shown.map((row) => {
        const label = LABELS[row.key] ?? row.key;
        return (
          <label key={row.key}>
            {label} {feel[row.key]}
            <input
              type="range"
              min={row.min}
              max={row.max}
              value={feel[row.key]}
              aria-label={label}
              onChange={(event) => {
                const next = { ...feel, [row.key]: Number(event.target.value) };
                props.onTune({
                  gravity: next.gravity,
                  jump: next.jump,
                  fireRate: next.fire,
                  shake: next.shake,
                  hitStop: next["hit-stop"],
                  volume: next.volume,
                });
              }}
            />
          </label>
        );
      })}
      <label>
        Seed {props.seed}
        <input
          type="range"
          min={0}
          max={9999}
          value={props.seed}
          aria-label="Seed"
          onChange={(event) => props.onTune({ seed: Number(event.target.value) })}
        />
      </label>
      {hidden.length ? (
        <span className="meta game-feel-hidden">
          This game does not use {hidden.join(", ")}.{" "}
          <button
            type="button"
            className="btn small ghost"
            disabled={props.sending !== null}
            onClick={() => props.onWire(hidden)}
          >
            {props.sending === "wire" ? "Sending…" : "Ask the agent to add them"}
          </button>
        </span>
      ) : null}
    </>
  );
}
