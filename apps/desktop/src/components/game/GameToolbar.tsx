import { GAME_ITERATE_CHIPS, type AgentSession } from "@locus/shared";
import { MenuItem, MenuSep, OverflowMenu } from "@/components/layout/OverflowMenu";

type Toggle = { on: boolean; flip: () => void };

/** The game half of the canvas toolbar: Play, Fix, Tune, and the Share and Advanced menus. */
export function GameToolbar(props: {
  session: AgentSession;
  /** There is a game on the canvas. */
  ready: boolean;
  play: Toggle;
  tune: Toggle;
  feedback: Toggle & { count: number };
  studio: Toggle;
  controls: Toggle;
  pause: Toggle;
  debug: Toggle;
  touch: Toggle;
  gamepad: Toggle;
  mute: Toggle;
  fixing: boolean;
  onFix: () => void;
  linkCopied: boolean;
  onPlayLink: () => void;
  onPopOut: () => void;
  exporting: boolean;
  onExport: () => void;
  playtesting: boolean;
  playtested: boolean;
  onPlaytest: () => void;
  onFixPlaytest: () => void;
  /** The change being sent to the agent, if any. */
  sending: string | null;
  onIterate: (id: (typeof GAME_ITERATE_CHIPS)[number]["id"]) => void;
  onApplyBrief: () => void;
  onKeepFeel: () => void;
  onReset: () => void;
  canReplay: boolean;
  onReplay: () => void;
  recording: boolean;
  onRecord: () => void;
}) {
  const { ready, sending } = props;
  const idle = ready && sending === null;
  return (
    <>
      {props.session.assetRefs?.length ? (
        <div className="linked-assets" data-testid="linked-assets-canvas">
          {props.session.assetRefs.map((row) => (
            <span key={row.sessionId} className="linked-asset-chip" title={row.title}>
              @{row.slug}
            </span>
          ))}
        </div>
      ) : null}
      <div className="control-cluster" role="group" aria-label="Play">
        <button
          type="button"
          className={`btn small ${props.play.on ? "on" : ""}`}
          disabled={!ready}
          title="Focus the canvas and send keys to the game (Esc exits)"
          onClick={props.play.flip}
        >
          {props.play.on ? "Exit play" : "Play"}
        </button>
        <button
          type="button"
          className="btn small"
          disabled={!ready || props.fixing}
          title="Send the run you just played to the agent"
          onClick={props.onFix}
        >
          Fix this
        </button>
      </div>
      <button
        type="button"
        className={`btn small ghost ${props.tune.on ? "on" : ""}`}
        aria-pressed={props.tune.on}
        disabled={!ready}
        title="Change gravity, jump and other feel settings while the game runs"
        onClick={props.tune.flip}
      >
        Tune
      </button>
      {props.feedback.count ? (
        <button
          type="button"
          className={`btn small ghost ${props.feedback.on ? "on" : ""}`}
          aria-pressed={props.feedback.on}
          title="Notes and scores from people with your play link"
          onClick={props.feedback.flip}
        >
          Feedback ({props.feedback.count})
        </button>
      ) : null}
      <OverflowMenu title="Share" label="Share" toggleClassName="btn small ghost">
        <MenuItem disabled={!ready} onClick={props.onPlayLink}>
          {props.linkCopied ? "Play link copied" : "Copy play link"}
        </MenuItem>
        <MenuItem pressed={props.feedback.on} onClick={props.feedback.flip}>
          Tester feedback
        </MenuItem>
        <MenuItem disabled={!ready} onClick={props.onPopOut}>
          Pop-out play
        </MenuItem>
        <MenuItem disabled={!ready || props.exporting} onClick={props.onExport}>
          {props.exporting ? "Exporting…" : "Export zip"}
        </MenuItem>
      </OverflowMenu>
      <OverflowMenu title="Advanced" label="Advanced" toggleClassName="btn small ghost">
        <MenuItem
          disabled={!ready || props.playtesting}
          title="A bot plays the game and reports errors"
          onClick={props.onPlaytest}
        >
          {props.playtesting ? "Playtesting…" : "Playtest"}
        </MenuItem>
        <MenuItem pressed={props.studio.on} onClick={props.studio.flip}>
          Studio
        </MenuItem>
        <MenuItem pressed={props.controls.on} onClick={props.controls.flip}>
          Controls
        </MenuItem>
        <MenuSep />
        {GAME_ITERATE_CHIPS.map((chip) => (
          <MenuItem key={chip.id} disabled={!idle} onClick={() => props.onIterate(chip.id)}>
            {sending === chip.id ? `${chip.title}…` : chip.title}
          </MenuItem>
        ))}
        <MenuSep />
        <MenuItem disabled={!idle || !props.playtested} onClick={props.onFixPlaytest}>
          {sending === "fix" ? "Fixing…" : "Fix from playtest"}
        </MenuItem>
        <MenuItem disabled={!idle} onClick={props.onApplyBrief}>
          {sending === "brief" ? "Applying…" : "Apply brief"}
        </MenuItem>
        <MenuItem disabled={!idle} onClick={props.onKeepFeel}>
          {sending === "feel" ? "Saving…" : "Keep feel"}
        </MenuItem>
        <MenuSep />
        <MenuItem disabled={!ready} onClick={props.onReset}>
          Reset
        </MenuItem>
        <MenuItem pressed={props.pause.on} disabled={!ready} onClick={props.pause.flip}>
          {props.pause.on ? "Resume" : "Pause"}
        </MenuItem>
        <MenuItem disabled={!ready || !props.canReplay} onClick={props.onReplay}>
          Replay
        </MenuItem>
        <MenuSep />
        <MenuItem checked={props.debug.on} disabled={!ready} onClick={props.debug.flip}>
          Debug
        </MenuItem>
        <MenuItem checked={props.touch.on} disabled={!ready} onClick={props.touch.flip}>
          Touch
        </MenuItem>
        <MenuItem checked={props.gamepad.on} disabled={!ready} onClick={props.gamepad.flip}>
          Gamepad
        </MenuItem>
        <MenuItem disabled={!ready || props.recording} onClick={props.onRecord}>
          {props.recording ? "Recording…" : "Record 15s"}
        </MenuItem>
        <MenuItem checked={props.mute.on} disabled={!ready} onClick={props.mute.flip}>
          {props.mute.on ? "Unmute" : "Mute"}
        </MenuItem>
      </OverflowMenu>
    </>
  );
}
