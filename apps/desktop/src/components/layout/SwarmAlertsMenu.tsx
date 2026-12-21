import { useEffect, useRef, useState } from "react";
import type { SwarmAlertSettings } from "@/lib/swarmAlerts";

let audio: AudioContext | null | undefined;

/** A short two-note chime for a run that starts waiting on you. Quiet failure without audio. */
export function playWaitingChime(): void {
  try {
    const Ctor =
      globalThis.AudioContext ??
      (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    audio ??= new Ctor();
    const ctx = audio;
    if (ctx.state === "suspended") void ctx.resume().catch(() => undefined);
    const start = ctx.currentTime;
    [660, 880].forEach((freq, index) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const t = start + index * 0.14;
      osc.type = "sine";
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.12, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.25);
    });
  } catch {
    audio = null;
  }
}

function numberOrUndefined(raw: string): number | undefined {
  const value = Number(raw);
  return raw.trim() && Number.isFinite(value) && value > 0 ? value : undefined;
}

/**
 * Open state for a small popover anchored in `ref`: closes on a click outside it and on Esc
 * (without letting Esc also leave full screen), handing focus back to its trigger.
 */
export function usePopover<T extends HTMLElement = HTMLDivElement>() {
  const [open, setOpen] = useState(false);
  const ref = useRef<T>(null);
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false);
    };
    const esc = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        event.preventDefault();
        setOpen(false);
        ref.current?.querySelector<HTMLElement>("[aria-expanded]")?.focus();
      }
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc, true);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", esc, true);
    };
  }, [open]);
  return { open, setOpen, ref };
}

/** Budgets, the stall threshold, and the waiting chime. */
export function SwarmAlertsForm(props: {
  settings: SwarmAlertSettings;
  onChange: (settings: SwarmAlertSettings) => void;
}) {
  const { settings } = props;
  const set = (patch: Partial<SwarmAlertSettings>) => {
    const next = { ...settings, ...patch };
    for (const key of ["runUsd", "hourUsd"] as const) if (next[key] == null) delete next[key];
    props.onChange(next);
  };
  return (
    <>
      <label>
        <span>Budget per run</span>
        <span className="swarm-alerts-input">
          $
          <input
            type="number"
            min={0}
            step={0.5}
            inputMode="decimal"
            placeholder="None"
            defaultValue={settings.runUsd ?? ""}
            data-testid="swarm-alerts-run"
            onChange={(event) => set({ runUsd: numberOrUndefined(event.target.value) })}
          />
        </span>
        <small>Warns as a chat nears it, and when its burn will pass it soon.</small>
      </label>
      <label>
        <span>Budget per hour</span>
        <span className="swarm-alerts-input">
          $
          <input
            type="number"
            min={0}
            step={1}
            inputMode="decimal"
            placeholder="None"
            defaultValue={settings.hourUsd ?? ""}
            data-testid="swarm-alerts-hour"
            onChange={(event) => set({ hourUsd: numberOrUndefined(event.target.value) })}
          />
        </span>
        <small>The whole swarm's burn rate, projected over an hour.</small>
      </label>
      <label>
        <span>Stalled after</span>
        <span className="swarm-alerts-input">
          <input
            type="number"
            min={0}
            step={1}
            defaultValue={settings.stallMin}
            data-testid="swarm-alerts-stall"
            onChange={(event) => {
              const value = Number(event.target.value);
              if (Number.isFinite(value) && value >= 0) set({ stallMin: Math.round(value) });
            }}
          />
          min
        </span>
        <small>A live run with no message or tool call that long. 0 turns it off.</small>
      </label>
      <label className="swarm-alerts-check">
        <input
          type="checkbox"
          checked={settings.sound}
          data-testid="swarm-alerts-sound"
          onChange={(event) => {
            set({ sound: event.target.checked });
            if (event.target.checked) playWaitingChime();
          }}
        />
        <span>Chime when a run starts waiting on you</span>
      </label>
    </>
  );
}

/** The swarm's Alerts button: budgets, the stall threshold, and the waiting chime. */
export function SwarmAlertsMenu(props: {
  settings: SwarmAlertSettings;
  onChange: (settings: SwarmAlertSettings) => void;
  /** Alerts showing right now, for the button's badge. */
  active: number;
}) {
  const { open, setOpen, ref } = usePopover();
  return (
    <div className="swarm-alerts-menu" ref={ref}>
      <button
        type="button"
        className={`btn small ghost${props.active ? " has-alerts" : ""}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        data-testid="swarm-alerts"
        title="Budgets, stalled runs, and a chime when a run needs you"
        onClick={() => setOpen((value) => !value)}
      >
        Alerts
        {props.active ? <span className="swarm-alerts-badge">{props.active}</span> : null}
      </button>
      {open ? (
        <div className="swarm-alerts-pop" role="dialog" aria-label="Swarm alerts">
          <SwarmAlertsForm settings={props.settings} onChange={props.onChange} />
        </div>
      ) : null}
    </div>
  );
}
