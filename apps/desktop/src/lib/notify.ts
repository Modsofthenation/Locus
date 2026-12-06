export function shouldMarkUnread(sessionId: string, selectedId: string | null): boolean {
  return sessionId !== selectedId;
}

export function shouldNotifyTurn(
  sessionId: string,
  selectedId: string | null,
  hidden: boolean,
  enabled = true,
): boolean {
  return enabled && (hidden || sessionId !== selectedId);
}

export function isFinishedAutomationRun(status: string): boolean {
  return status === "succeeded" || status === "failed" || status === "skipped";
}

export function shouldMarkAutomationUnread(
  automationId: string,
  selectedAutomationId: string | null,
  section: string,
): boolean {
  return section !== "automations" || selectedAutomationId !== automationId;
}

export function shouldNotifyAutomationRun(
  automationId: string,
  selectedAutomationId: string | null,
  section: string,
  hidden: boolean,
  enabled = true,
): boolean {
  return (
    enabled && (hidden || shouldMarkAutomationUnread(automationId, selectedAutomationId, section))
  );
}

export function shouldNotifyNeedsYou(
  sessionId: string,
  selectedId: string | null,
  hidden: boolean,
  enabled = true,
): boolean {
  return shouldNotifyTurn(sessionId, selectedId, hidden, enabled);
}

export function notifyTurnDone(
  title: string,
  body = "Turn finished",
  enabled = true,
  onClick?: () => void,
): void {
  if (!enabled) return;
  if (typeof Notification === "undefined") return;
  if (Notification.permission === "denied") return;
  const show = () => {
    try {
      const note = new Notification(title, { body, silent: false });
      if (onClick) {
        note.onclick = () => {
          try {
            window.focus();
          } catch {
            /* focus is best effort */
          }
          onClick();
          note.close();
        };
      }
    } catch {
      /* ignore missing Notification support */
    }
  };
  if (Notification.permission === "granted") {
    show();
    return;
  }
  void Notification.requestPermission().then((permission) => {
    if (permission === "granted") show();
  });
}

/**
 * The operator is not looking at Locus: the window is minimized or hidden, or it is on screen but
 * another app has focus. `document.hidden` alone misses the second case, so a turn finishing in the
 * open chat behind another window would never notify.
 */
export function windowInBackground(doc: Pick<Document, "hidden" | "hasFocus"> = document): boolean {
  if (doc.hidden) return true;
  try {
    return !doc.hasFocus();
  } catch {
    return false;
  }
}
