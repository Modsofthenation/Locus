import { sectionMetaFor } from "@/components/layout/sidebar/sectionMeta";
import { LABS_SECTIONS } from "@/lib/labs";

/**
 * Settings → Labs. Areas outside the core loop (run agents in parallel, compare, merge) stay
 * out of the rail's More menu until this is on. Pinned areas and existing chats are untouched.
 */
export function LabsSettings(props: {
  /** Labs on right now, saved or automatic. */
  enabled: boolean;
  /** True when no choice is saved and `enabled` comes from how this install is used. */
  automatic: boolean;
  onChange: (labs: boolean) => void;
}) {
  const meta = sectionMetaFor("developer");
  return (
    <div className="notify-layout">
      <p className="notify-lead">
        Locus is built around running several agents on one task, comparing their attempts, and
        merging the one that works. Labs areas sit outside that loop. They keep working, but stay
        out of More until you turn them on.
      </p>

      <section className="notify-card">
        <header className="notify-card-head">
          <div className="notify-card-copy">
            <h3>Labs</h3>
            <p>
              {props.automatic
                ? `${props.enabled ? "On" : "Off"} automatically, based on whether this install already uses a Labs area.`
                : "Pinned Labs areas stay on the rail either way."}
            </p>
          </div>
        </header>
        <ul className="notify-sources">
          <li className="notify-row">
            <div className="notify-row-copy">
              <strong>Show Labs areas in More</strong>
              <span>Also lists Swarm in Appearance → Product mode.</span>
            </div>
            <button
              type="button"
              className={`settings-switch ${props.enabled ? "on" : ""}`}
              role="switch"
              aria-checked={props.enabled}
              aria-label="Show Labs areas in More"
              data-testid="labs-toggle"
              onClick={() => props.onChange(!props.enabled)}
            />
          </li>
          {LABS_SECTIONS.map((id) => (
            <li key={id} className="notify-row" data-testid={`labs-area-${id}`}>
              <div className="notify-row-copy">
                <strong>{meta[id].label}</strong>
                <span>{meta[id].description}</span>
              </div>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
