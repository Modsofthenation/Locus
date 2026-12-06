import { useState } from "react";
import { formatPhoneToken, preferredPairingLink } from "@locus/shared";
import { api } from "@/lib/api";
import { useStore } from "@/state/store";
import { PairingQr } from "./PairingQr";
import { policyControlLocked } from "./PolicyBanner";

type PhoneStatus = Awaited<ReturnType<typeof api.phone>>;

/**
 * Optional setup step: pair a phone to watch agents and answer approvals away from the desk.
 * Off until the person turns it on, because it opens Locus to the local network (HTTPS with a
 * pairing token) after the next restart. Turning it on shows the QR code right here.
 */
export function SetupPhoneStep() {
  const { state, dispatch } = useStore();
  const [phone, setPhone] = useState<PhoneStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const locked = policyControlLocked(state.config, "phoneRemote");
  const link = phone?.enabled && phone.urls.length ? preferredPairingLink(phone.urls) : undefined;

  async function pair() {
    setBusy(true);
    setError(null);
    try {
      setPhone(await api.setPhone(true));
      // The wizard saves the config it holds when it closes: hand it the paired one so that
      // save does not turn the phone remote back off.
      dispatch({ type: "config", config: await api.config() });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not turn on phone pairing");
    } finally {
      setBusy(false);
    }
  }

  return (
    <li data-testid="setup-phone">
      <strong>Watch your agents from your phone</strong>
      <span>
        Optional. Get approvals and see agents work on your phone. Locus then also listens on your
        local network over HTTPS, with a pairing token, after its next restart. Turn it off any time
        in Settings → Phone.
      </span>
      {phone?.enabled && phone.token ? (
        <div className="setup-phone-pair">
          {link ? <PairingQr url={link.http} label="Scan to pair your phone" /> : null}
          <span className="hint">
            {link
              ? "Scan with your phone camera, then restart Locus so it listens on the LAN."
              : "No LAN address yet. Join Wi-Fi or Tailscale, then pair from Settings → Phone."}{" "}
            Token <code data-testid="setup-phone-token">{formatPhoneToken(phone.token)}</code>
          </span>
        </div>
      ) : (
        <div className="setup-step-actions">
          <button
            type="button"
            className="btn small"
            disabled={busy || locked}
            title={locked ? "Your organization manages phone pairing" : undefined}
            onClick={() => void pair()}
          >
            {busy ? "Turning on…" : "Scan to pair a phone"}
          </button>
        </div>
      )}
      {error ? <span className="is-danger">{error}</span> : null}
    </li>
  );
}
