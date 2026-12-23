import { useEffect, useRef, useState } from "react";
import { actionError } from "@/lib/actionError";
import { api, type GamePlayLink } from "@/lib/api";

/** The unlisted play link: make it, copy it, update it, open it to the internet, turn it off. */
export function useGamePlayLink(sessionId: string | undefined, onError: (message: string) => void) {
  const [link, setLink] = useState<GamePlayLink | null>(null);
  const [publicBase, setPublicBase] = useState<string | undefined>();
  const [publicError, setPublicError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const current = useRef(sessionId);
  current.current = sessionId;

  useEffect(() => {
    setLink(null);
    setCopied(false);
    setBusy(false);
    setPublicError(null);
  }, [sessionId]);

  async function run(fallback: string, action: (id: string, live: () => boolean) => Promise<void>) {
    if (!sessionId || busy) return;
    const id = sessionId;
    const live = () => current.current === id;
    setBusy(true);
    try {
      await action(id, live);
    } catch (err) {
      if (live()) onError(actionError(err, fallback));
    } finally {
      if (live()) setBusy(false);
    }
  }

  const publicUrl = link && publicBase ? `${publicBase}/${link.token}/` : undefined;

  async function copyText(next: GamePlayLink, base = publicBase) {
    const open = base ? `${base}/${next.token}/` : undefined;
    try {
      // The address that works for anyone comes alone, so it can be pasted as it is.
      await navigator.clipboard.writeText(
        open ?? [next.url, ...next.lanUrls].filter(Boolean).join("\n"),
      );
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      /* the panel shows the address */
    }
  }

  return {
    link,
    publicUrl,
    publicError,
    copied,
    busy,
    copy: () => (link ? copyText(link) : Promise.resolve()),
    close: () => setLink(null),
    open: () =>
      run("Could not make a play link", async (id, live) => {
        const next = await api.playLink(id);
        const status = await Promise.resolve()
          .then(() => api.tailscale())
          .catch(() => undefined);
        if (!live()) return;
        setPublicBase(status?.playUrl);
        setLink(next);
        await copyText(next, status?.playUrl);
      }),
    update: () =>
      run("Could not share the current version", async (id, live) => {
        const next = await api.updatePlayLink(id);
        if (live()) setLink(next);
      }),
    turnOff: async () => {
      if (!window.confirm("Turn off this play link? Anyone who has it can no longer play.")) return;
      await run("Could not turn off the play link", async (id, live) => {
        await api.stopPlayLink(id);
        if (live()) setLink(null);
      });
    },
    setPublic: async (on: boolean) => {
      const question = on
        ? "Open play links to the internet? Anyone who has a play link for any of your games will be able to play it from anywhere, while this computer is on. Nothing else in Locus is opened."
        : "Close play links to the internet? This applies to all your games.";
      if (!window.confirm(question)) return;
      setPublicError(null);
      await run("Could not change who can reach the link", async (_id, live) => {
        const status = await api.setPlayPublic(on);
        if (!live()) return;
        setPublicBase(status.playUrl);
        if (Boolean(status.playUrl) === on) return;
        setPublicError(
          status.error ??
            (on
              ? "Install Tailscale on this computer and sign in, then try again."
              : "Play links are still public."),
        );
      });
    },
  };
}
