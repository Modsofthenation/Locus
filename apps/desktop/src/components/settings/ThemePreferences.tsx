import { useId, useState } from "react";
import {
  MAX_THEME_OVERLAYS,
  THEME_OPTIONS,
  THEME_OVERLAY_AGENT_STATES,
  themeFitsScheme,
  type CustomTheme,
  type ThemeOverlay,
  type ThemeOverlayPatch,
  type ThemeScheduleSlot,
  type ThemePreferences as Preferences,
  type ThemeRef,
} from "@locus/shared";

export interface ThemeWorkspace {
  key: string;
  label: string;
}

const OVERLAY_COLORS: { key: keyof ThemeOverlayPatch; label: string; fallback: string }[] = [
  { key: "accent", label: "Accent", fallback: "#8169c3" },
  { key: "topbar", label: "Top bar", fallback: "#2b2b31" },
  { key: "frame", label: "Frame", fallback: "#e5484d" },
  { key: "stripe", label: "Stripe", fallback: "#e5484d" },
];

const AGENT_STATE_LABELS = {
  running: "Running",
  waiting: "Waiting on you",
  error: "Error",
  idle: "Idle",
} as const;

function newOverlayId(overlays: readonly ThemeOverlay[]): string {
  const taken = new Set(overlays.map(({ id }) => id));
  for (let n = overlays.length + 1; ; n += 1) {
    const id = `overlay-${n}`;
    if (!taken.has(id)) return id;
  }
}

function ContextOverlays({
  overlays,
  workspaces,
  onChange,
}: {
  overlays: readonly ThemeOverlay[];
  workspaces: readonly ThemeWorkspace[];
  onChange: (overlays: ThemeOverlay[]) => void;
}) {
  const update = (index: number, next: Partial<ThemeOverlay>) =>
    onChange(overlays.map((row, i) => (i === index ? { ...row, ...next } : row)));
  const add = (overlay: Omit<ThemeOverlay, "id">) =>
    onChange([...overlays, { id: newOverlayId(overlays), ...overlay }]);
  const full = overlays.length >= MAX_THEME_OVERLAYS;

  return (
    <div className="theme-overlays" data-testid="theme-overlays">
      <span className="theme-overlay-title">Context overlays</span>
      <p className="theme-editor-hint">
        Tint parts of any theme while every condition holds. Later overlays win.
      </p>
      {overlays.map((overlay, index) => {
        const n = index + 1;
        const states = overlay.when.agentState ?? [];
        const setWhen = (when: ThemeOverlay["when"]) =>
          update(index, { when: { ...overlay.when, ...when } });
        const setColor = (key: keyof ThemeOverlayPatch, value?: string) => {
          const patch = { ...overlay.patch };
          if (value) patch[key] = value;
          else delete patch[key];
          update(index, { patch });
        };
        return (
          <fieldset className="theme-overlay" key={overlay.id}>
            <div className="theme-schedule-row">
              <label>
                <input
                  type="checkbox"
                  aria-label={`Overlay ${n} on`}
                  checked={overlay.enabled !== false}
                  onChange={(event) =>
                    update(index, { enabled: event.target.checked ? undefined : false })
                  }
                />
                On
              </label>
              <input
                type="text"
                aria-label={`Overlay ${n} name`}
                maxLength={40}
                value={overlay.name}
                onChange={(event) => update(index, { name: event.target.value })}
              />
              <button
                type="button"
                className="btn small ghost"
                aria-label={`Remove overlay ${n}`}
                onClick={() => onChange(overlays.filter((_, i) => i !== index))}
              >
                Remove
              </button>
            </div>
            <div className="theme-schedule-row">
              {workspaces.length || overlay.when.workspace ? (
                <select
                  aria-label={`Overlay ${n} workspace`}
                  value={overlay.when.workspace ?? ""}
                  onChange={(event) => setWhen({ workspace: event.target.value || undefined })}
                >
                  <option value="">Any workspace</option>
                  {overlay.when.workspace &&
                  !workspaces.some(({ key }) => key === overlay.when.workspace) ? (
                    <option value={overlay.when.workspace}>{overlay.when.workspace}</option>
                  ) : null}
                  {workspaces.map(({ key, label }) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                </select>
              ) : null}
              <input
                type="text"
                aria-label={`Overlay ${n} branch`}
                placeholder="Any branch, or main, release/*"
                maxLength={128}
                value={overlay.when.branch ?? ""}
                onChange={(event) => setWhen({ branch: event.target.value || undefined })}
              />
            </div>
            <div className="theme-schedule-row" role="group" aria-label={`Overlay ${n} agent`}>
              {THEME_OVERLAY_AGENT_STATES.map((state) => (
                <label key={state}>
                  <input
                    type="checkbox"
                    checked={states.includes(state)}
                    onChange={(event) => {
                      const next = THEME_OVERLAY_AGENT_STATES.filter((s) =>
                        s === state ? event.target.checked : states.includes(s),
                      );
                      setWhen({ agentState: next.length ? next : undefined });
                    }}
                  />
                  {AGENT_STATE_LABELS[state]}
                </label>
              ))}
            </div>
            <div className="theme-editor-stops">
              {OVERLAY_COLORS.map(({ key, label, fallback }) => {
                const value = overlay.patch[key];
                return (
                  <span className="theme-editor-stop" key={key} data-unset={value ? undefined : ""}>
                    <input
                      type="color"
                      aria-label={`Overlay ${n} ${label.toLowerCase()}`}
                      value={value ?? fallback}
                      onChange={(event) => setColor(key, event.target.value)}
                    />
                    {label}
                    {value ? (
                      <button
                        type="button"
                        className="btn small ghost"
                        aria-label={`Clear overlay ${n} ${label.toLowerCase()}`}
                        onClick={() => setColor(key)}
                      >
                        Clear
                      </button>
                    ) : null}
                  </span>
                );
              })}
            </div>
          </fieldset>
        );
      })}
      {full ? null : (
        <div className="theme-schedule-row">
          <button
            type="button"
            className="btn small"
            onClick={() => add({ name: "Overlay", when: {}, patch: {} })}
          >
            Add an overlay
          </button>
          <button
            type="button"
            className="btn small"
            onClick={() =>
              add({
                name: "Warn on main",
                when: { branch: "main" },
                patch: { stripe: "#e5484d", frame: "#e5484d" },
              })
            }
          >
            Warn on main
          </button>
        </div>
      )}
    </div>
  );
}

export function ThemePreferences({
  preferences,
  themes,
  workspaces,
  onChange,
}: {
  preferences?: Preferences;
  themes: readonly CustomTheme[];
  workspaces: readonly ThemeWorkspace[];
  onChange: (preferences: Preferences) => void;
}) {
  const [workspaceKey, setWorkspaceKey] = useState("");
  const formId = useId();
  const workspace = workspaces.find(({ key }) => workspaceKey === key);
  const accent = workspace && preferences?.workspaceAccents?.[workspace.key];
  const options = [...THEME_OPTIONS, ...themes];
  const workspaceTheme = workspace && preferences?.workspaceThemes?.[workspace.key];
  const schedule = preferences?.schedule ?? [];

  function setAccent(color?: string) {
    if (!workspace) return;
    const workspaceAccents = { ...preferences?.workspaceAccents };
    if (color) workspaceAccents[workspace.key] = color;
    else delete workspaceAccents[workspace.key];
    onChange({ ...preferences, workspaceAccents });
  }

  function setWorkspaceTheme(theme?: ThemeRef) {
    if (!workspace) return;
    const workspaceThemes = { ...preferences?.workspaceThemes };
    if (theme) workspaceThemes[workspace.key] = theme;
    else delete workspaceThemes[workspace.key];
    onChange({ ...preferences, workspaceThemes });
  }

  function setSchedule(next: ThemeScheduleSlot[]) {
    onChange({ ...preferences, schedule: next });
  }

  const themeSelect = (
    id: string,
    value: string,
    onPick: (id: ThemeRef) => void,
    label: string,
  ) => (
    <select
      id={id}
      aria-label={label}
      value={value}
      onChange={(e) => onPick(e.target.value as ThemeRef)}
    >
      {options.map((theme) => (
        <option key={theme.id} value={theme.id}>
          {theme.name}
        </option>
      ))}
    </select>
  );

  return (
    <details className="theme-preferences">
      <summary>Automatic themes, schedules and workspace themes</summary>
      <div className="theme-editor-grid">
        <label>
          <input
            type="checkbox"
            checked={preferences?.followSystem ?? false}
            onChange={(event) => onChange({ ...preferences, followSystem: event.target.checked })}
          />
          Follow system appearance
        </label>
        {(["light", "dark"] as const).map((scheme) => (
          <div className="field" key={scheme}>
            <label htmlFor={`${formId}-${scheme}`}>
              {scheme === "light" ? "Light theme" : "Dark theme"}
            </label>
            <select
              id={`${formId}-${scheme}`}
              value={preferences?.[scheme] ?? (scheme === "light" ? "paper" : "ember")}
              onChange={(event) =>
                onChange({ ...preferences, [scheme]: event.target.value as ThemeRef })
              }
            >
              {options
                .filter((theme) => themeFitsScheme(theme.id, scheme, themes))
                .map((theme) => (
                  <option key={theme.id} value={theme.id}>
                    {theme.name}
                  </option>
                ))}
            </select>
          </div>
        ))}
      </div>
      <div className="theme-schedule" data-testid="theme-schedule">
        <label>
          <input
            type="checkbox"
            checked={preferences?.scheduleOn ?? false}
            onChange={(event) =>
              onChange({
                ...preferences,
                scheduleOn: event.target.checked,
                schedule: schedule.length
                  ? schedule
                  : [
                      { at: "08:00", theme: preferences?.light ?? "paper" },
                      { at: "19:00", theme: preferences?.dark ?? "ember" },
                    ],
              })
            }
          />
          Switch themes by time of day
        </label>
        {preferences?.scheduleOn ? (
          <>
            <p className="theme-editor-hint">
              Each theme runs from its time until the next one. A schedule wins over following the
              system; a workspace theme wins over both.
            </p>
            {schedule.map((slot, index) => (
              <div className="theme-schedule-row" key={`${slot.at}-${index}`}>
                <input
                  type="time"
                  aria-label={`Slot ${index + 1} start`}
                  value={slot.at}
                  onChange={(event) =>
                    setSchedule(
                      schedule.map((row, i) =>
                        i === index ? { ...row, at: event.target.value } : row,
                      ),
                    )
                  }
                />
                {themeSelect(
                  `${formId}-slot-${index}`,
                  slot.theme,
                  (theme) =>
                    setSchedule(schedule.map((row, i) => (i === index ? { ...row, theme } : row))),
                  `Slot ${index + 1} theme`,
                )}
                <button
                  type="button"
                  className="btn small ghost"
                  aria-label={`Remove slot ${index + 1}`}
                  onClick={() => setSchedule(schedule.filter((_, i) => i !== index))}
                >
                  Remove
                </button>
              </div>
            ))}
            {schedule.length < 8 ? (
              <button
                type="button"
                className="btn small"
                onClick={() => setSchedule([...schedule, { at: "12:00", theme: "ember" }])}
              >
                Add a time
              </button>
            ) : null}
          </>
        ) : null}
      </div>
      {workspaces.length ? (
        <div className="theme-editor-grid">
          <div className="field">
            <label htmlFor={`${formId}-workspace`}>Workspace</label>
            <select
              id={`${formId}-workspace`}
              value={workspace?.key ?? ""}
              onChange={(event) => setWorkspaceKey(event.target.value)}
            >
              <option value="">Choose a project or repository</option>
              {workspaces.map(({ key, label }) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          {workspace ? (
            <div className="field">
              <label htmlFor={`${formId}-accent`}>Workspace accent</label>
              <input
                id={`${formId}-accent`}
                type="color"
                value={accent ?? "#8169c3"}
                onChange={(event) => setAccent(event.target.value)}
              />
              {accent ? (
                <button type="button" className="btn small ghost" onClick={() => setAccent()}>
                  Clear accent
                </button>
              ) : null}
            </div>
          ) : null}
          {workspace ? (
            <div className="field">
              <label htmlFor={`${formId}-workspace-theme`}>Workspace theme</label>
              <select
                id={`${formId}-workspace-theme`}
                value={workspaceTheme ?? ""}
                onChange={(event) =>
                  setWorkspaceTheme((event.target.value || undefined) as ThemeRef | undefined)
                }
              >
                <option value="">Use the app theme</option>
                {options.map((theme) => (
                  <option key={theme.id} value={theme.id}>
                    {theme.name}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
        </div>
      ) : null}
      <ContextOverlays
        overlays={preferences?.overlays ?? []}
        workspaces={workspaces}
        onChange={(overlays) => onChange({ ...preferences, overlays })}
      />
    </details>
  );
}
