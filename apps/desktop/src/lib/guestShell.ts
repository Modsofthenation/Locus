import { useEffect, type MutableRefObject } from "react";
import { isGuestReady, isGuestStarting } from "@locus/shared";
import { api, type ShareFile } from "@/lib/api";

export function useGuestSessionReset(sessionId: string | undefined, reset: () => void): void {
  useEffect(() => {
    reset();
    // reset is the shell's session-switch identity, not a render dep
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);
}

export function useGuestShareFiles(
  sessionId: string | undefined,
  setFiles: (files: ShareFile[]) => void,
): void {
  useEffect(() => {
    let cancelled = false;
    void api
      .shareFiles(sessionId)
      .then(({ files }) => {
        if (!cancelled) setFiles(files);
      })
      .catch(() => {
        if (!cancelled) setFiles([]);
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId, setFiles]);
}

export function useGuestBootLogs(input: {
  sessionId: string | undefined;
  enabled: boolean;
  setText: (text: string) => void;
  intervalMs?: number;
}): void {
  const { sessionId, enabled, setText, intervalMs = 1000 } = input;
  useEffect(() => {
    if (!enabled || !sessionId) return;
    let cancelled = false;
    async function tick() {
      if (!sessionId) return;
      try {
        const { text } = await api.vmLogs(sessionId);
        if (!cancelled) setText(text);
      } catch {
        /* ignore */
      }
    }
    void tick();
    const id = setInterval(() => void tick(), intervalMs);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [enabled, sessionId, setText, intervalMs]);
}

export function useGuestLogsOffReset(
  vmId: string | undefined,
  logsOff: MutableRefObject<boolean>,
  setBootLog: (text: string) => void,
): void {
  useEffect(() => {
    logsOff.current = false;
    setBootLog("");
  }, [vmId, logsOff, setBootLog]);
}

export function useGuestFollowWorkspaceOpen(
  follow: boolean | undefined,
  setView: (view: "files") => void,
): void {
  useEffect(() => {
    if (!follow) return;
    setView("files");
  }, [follow, setView]);
}

export function guestStartingShowsLogs(status: string | undefined): boolean {
  return Boolean(status && isGuestStarting(status));
}

export function guestReadyForPreview(status: string | undefined): boolean {
  return isGuestReady(status);
}
