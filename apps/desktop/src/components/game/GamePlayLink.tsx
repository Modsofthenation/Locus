import { useRef } from "react";
import { PairingQr } from "@/components/settings/PairingQr";
import { useDialogFocus } from "@/lib/useDialogFocus";
import type { GamePlayLink } from "@/lib/api";

export function GamePlayLinkPanel(props: {
  link: GamePlayLink;
  /** Address that works from anywhere, once play links are open to the internet. */
  publicUrl?: string;
  publicError: string | null;
  copied: boolean;
  busy: boolean;
  /** The agent is changing the game, so there is no finished version to share. */
  working: boolean;
  onCopy: () => void;
  onUpdate: () => void;
  onTurnOff: () => void;
  onPublic: (on: boolean) => void;
  onClose: () => void;
}) {
  const { link } = props;
  const qrUrl = props.publicUrl || link.lanUrls[0] || link.url;
  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogFocus(true, props.onClose, dialogRef);
  return (
    <div
      className="game-play-link"
      role="dialog"
      aria-modal="true"
      aria-label="Play link"
      ref={dialogRef}
    >
      <header className="game-play-link-head">
        <p className="game-play-link-badge">Unlisted</p>
        <button
          type="button"
          className="btn small ghost"
          onClick={props.onClose}
          aria-label="Close play link"
        >
          Close
        </button>
      </header>
      <p className="game-play-link-copy">
        Anyone with this link can play and send you feedback. It is not listed anywhere else.
      </p>
      <PairingQr url={qrUrl} label="Play-on-phone QR code" />
      <ul className="phone-urls">
        {props.publicUrl ? <li>{props.publicUrl}</li> : null}
        <li>{link.url}</li>
        {link.lanUrls.map((row) => (
          <li key={row}>{row}</li>
        ))}
      </ul>
      <p className="game-play-link-copy">
        {props.publicUrl
          ? "The first address works from anywhere, while this computer is on."
          : "These addresses only work on your network. Open them to the internet with Tailscale to share further."}
      </p>
      {props.publicError ? (
        <p className="game-play-link-copy" role="alert">
          {props.publicError}
        </p>
      ) : null}
      <p className="game-play-link-copy">
        Players get the version from {new Date(link.publishedAt).toLocaleString()}.{" "}
        {link.outdated ? "Your game has changed since then." : "It is up to date."}
      </p>
      <div className="control-cluster">
        <button
          type="button"
          className="btn small"
          disabled={props.busy || props.working || !link.outdated}
          onClick={props.onUpdate}
        >
          Share current version
        </button>
        <button type="button" className="btn small ghost" onClick={props.onCopy}>
          {props.copied ? "Copied" : "Copy link"}
        </button>
        <button
          type="button"
          className="btn small ghost"
          disabled={props.busy}
          onClick={() => props.onPublic(!props.publicUrl)}
        >
          {props.publicUrl ? "Close to the internet" : "Open to the internet"}
        </button>
        <button
          type="button"
          className="btn small ghost"
          disabled={props.busy}
          onClick={props.onTurnOff}
        >
          Turn off link
        </button>
      </div>
    </div>
  );
}
