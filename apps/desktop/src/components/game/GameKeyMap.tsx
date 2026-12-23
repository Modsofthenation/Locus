import { GAME_INPUT_CODES, GAME_WASD_MAP, gameInputLabel } from "@locus/shared";
import { useState } from "react";
import { Select } from "@/components/layout/Select";

const OPTIONS = GAME_INPUT_CODES.map((code) => ({ value: code, label: gameInputLabel(code) }));

/** Which keys stand in for which. Only changed keys are listed. */
export function GameKeyMap(props: {
  map: Record<string, string>;
  onChange: (next: Record<string, string>) => void;
}) {
  const { map } = props;
  const [from, setFrom] = useState<string>("KeyW");
  const [to, setTo] = useState<string>("ArrowUp");
  const wasd = Object.entries(GAME_WASD_MAP).every(([key, value]) => map[key] === value);
  return (
    <div className="game-keys" role="group" aria-label="Remap">
      {Object.entries(map).map(([key, value]) => (
        <span key={key} className="game-key">
          {gameInputLabel(key)} works as {gameInputLabel(value)}
          <button
            type="button"
            className="btn small ghost"
            aria-label={`Remove ${gameInputLabel(key)} mapping`}
            onClick={() => {
              const next = { ...map };
              delete next[key];
              props.onChange(next);
            }}
          >
            Remove
          </button>
        </span>
      ))}
      <label className="game-key">
        Make
        <Select
          compact
          ariaLabel="Key to press"
          value={from}
          options={OPTIONS}
          onChange={setFrom}
        />
      </label>
      <label className="game-key">
        work as
        <Select
          compact
          ariaLabel="Key the game gets"
          value={to}
          options={OPTIONS}
          onChange={setTo}
        />
      </label>
      <button
        type="button"
        className="btn small"
        disabled={from === to}
        onClick={() => props.onChange({ ...map, [from]: to })}
      >
        Add
      </button>
      <button
        type="button"
        className="btn small ghost"
        disabled={wasd}
        onClick={() => props.onChange({ ...map, ...GAME_WASD_MAP })}
      >
        Move with WASD
      </button>
    </div>
  );
}
