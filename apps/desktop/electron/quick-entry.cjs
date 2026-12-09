// Quick chat: a small floating prompt box (tray menu "Start quick chat" or a global
// shortcut) that starts a Host agent in a private folder. The box only collects the
// prompt; the main window's renderer creates the chat and opens it.
// Keep channel names in sync with quick-entry-preload.cjs (sandboxed preloads cannot require this file).

const SUBMIT = "locus:quick-entry-submit";
const CANCEL = "locus:quick-entry-cancel";
const SHOWN = "locus:quick-entry-shown";
const DEFAULT_SHORTCUT = "CommandOrControl+Alt+Space";
const MAX_PROMPT = 20_000;
const WIDTH = 640;
const HEIGHT = 132;

/** Trim and cap the prompt the box sends. Empty is allowed: it opens a blank quick chat. */
function parseQuickPrompt(raw) {
  return typeof raw === "string" ? raw.trim().slice(0, MAX_PROMPT) : "";
}

/**
 * The global shortcut, from LOCUS_QUICK_CHAT_SHORTCUT when set.
 * "off", "none" or "false" disables it; unset uses the default.
 */
function quickEntryShortcut(env = process.env) {
  const raw = env.LOCUS_QUICK_CHAT_SHORTCUT;
  if (raw === undefined) return DEFAULT_SHORTCUT;
  const value = String(raw).trim();
  if (!value || /^(off|none|false|0)$/i.test(value)) return undefined;
  return value.slice(0, 100);
}

/** "CommandOrControl+Alt+Space" → "⌘⌥Space" on macOS, "Ctrl+Alt+Space" elsewhere. */
function shortcutLabel(accelerator, platform = process.platform) {
  if (!accelerator) return "";
  const mac = platform === "darwin";
  const names = {
    commandorcontrol: mac ? "⌘" : "Ctrl",
    cmdorctrl: mac ? "⌘" : "Ctrl",
    command: "⌘",
    cmd: "⌘",
    control: mac ? "⌃" : "Ctrl",
    ctrl: mac ? "⌃" : "Ctrl",
    alt: mac ? "⌥" : "Alt",
    option: "⌥",
    shift: mac ? "⇧" : "Shift",
    super: mac ? "⌘" : "Super",
    meta: mac ? "⌘" : "Super",
  };
  const parts = accelerator.split("+").map((part) => names[part.toLowerCase()] ?? part);
  return mac ? parts.join("") : parts.join("+");
}

function escapeHtml(text) {
  return String(text).replace(
    /[&<>"']/g,
    (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch],
  );
}

/** Self-contained page for the box (only .cjs files ship in the app bundle). */
function quickEntryHtml(shortcut, platform = process.platform) {
  const keyHint = shortcut ? ` · ${escapeHtml(shortcutLabel(shortcut, platform))} toggles` : "";
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>Quick chat</title>
<style>
  * { box-sizing: border-box; }
  html, body { margin: 0; height: 100%; background: #16181d; color: #e6e8eb; overflow: hidden;
    font: 14px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif; }
  body { display: flex; flex-direction: column; padding: 12px 14px 8px; border: 1px solid #2a2e36; border-radius: 10px; }
  textarea { flex: 1; width: 100%; resize: none; border: 0; outline: none; background: transparent;
    color: inherit; font-family: inherit; font-size: 16px; line-height: 1.45; }
  textarea::placeholder { color: #7d8590; }
  footer { display: flex; justify-content: space-between; gap: 12px; color: #7d8590; font-size: 12px; padding-top: 6px; }
  .where { color: #9da7b3; }
</style>
</head>
<body>
<textarea id="prompt" rows="3" placeholder="Ask anything — starts a quick chat" aria-label="Quick chat prompt" autofocus></textarea>
<footer>
  <span class="where">Host · private folder</span>
  <span>Enter to start · Shift+Enter new line · Esc to close${keyHint}</span>
</footer>
<script>
  const box = document.getElementById("prompt");
  const bridge = window.locusQuickEntry;
  function reset() { box.value = ""; box.focus(); }
  bridge && bridge.onShown(reset);
  box.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); bridge && bridge.cancel(); return; }
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      const prompt = box.value;
      box.value = "";
      bridge && bridge.submit(prompt);
    }
  });
  reset();
</script>
</body>
</html>`;
}

/**
 * Wire the quick chat box. `electron` is the module (injected for tests); `preload` is
 * the box's preload path; `onSubmit(prompt)` hands the prompt to the main window.
 */
function installQuickEntry({
  electron,
  ipcMain,
  preload,
  onSubmit,
  platform = process.platform,
  shortcut = quickEntryShortcut(), // null turns the global shortcut off
}) {
  const { BrowserWindow, globalShortcut, screen } = electron;
  let win;
  let registered = false;

  function isOurs(event) {
    return Boolean(win && !win.isDestroyed() && event && event.sender === win.webContents);
  }

  function hide() {
    if (win && !win.isDestroyed() && win.isVisible()) win.hide();
  }

  function create() {
    win = new BrowserWindow({
      width: WIDTH,
      height: HEIGHT,
      show: false,
      frame: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      backgroundColor: "#16181d",
      title: "Quick chat",
      webPreferences: {
        preload,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    if (platform === "darwin") {
      try {
        win.setAlwaysOnTop(true, "floating");
        win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
      } catch {
        /* older macOS: a plain always-on-top window is fine */
      }
    }
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (event) => event.preventDefault());
    win.on("blur", hide);
    win.on("closed", () => {
      win = undefined;
    });
    const html = quickEntryHtml(shortcut, platform);
    void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    return win;
  }

  /** Centre the box in the top third of the display under the pointer. */
  function place(target) {
    if (!screen) return;
    try {
      const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
      target.setPosition(
        Math.round(area.x + (area.width - WIDTH) / 2),
        Math.round(area.y + area.height / 4),
      );
    } catch {
      target.center();
    }
  }

  function open() {
    const target = win && !win.isDestroyed() ? win : create();
    place(target);
    target.show();
    target.focus();
    target.webContents.send(SHOWN);
  }

  function toggle() {
    if (win && !win.isDestroyed() && win.isVisible()) hide();
    else open();
  }

  ipcMain.on(SUBMIT, (event, raw) => {
    if (!isOurs(event)) return;
    hide();
    onSubmit(parseQuickPrompt(raw));
  });

  ipcMain.on(CANCEL, (event) => {
    if (!isOurs(event)) return;
    hide();
  });

  /** Call after app ready. Returns false when the shortcut is off or already taken. */
  function registerShortcut() {
    if (!shortcut || !globalShortcut || registered) return registered;
    try {
      registered = globalShortcut.register(shortcut, toggle);
    } catch {
      registered = false;
    }
    if (!registered) console.error(`Locus: could not register quick chat shortcut ${shortcut}`);
    return registered;
  }

  return {
    open,
    toggle,
    registerShortcut,
    /** Shortcut to show beside the tray item, when it registered. */
    accelerator: () => (registered ? shortcut : undefined),
    destroy() {
      if (registered) {
        try {
          globalShortcut.unregister(shortcut);
        } catch {
          /* already gone at quit */
        }
        registered = false;
      }
      if (win && !win.isDestroyed()) win.destroy();
      win = undefined;
    },
  };
}

module.exports = {
  CANCEL,
  DEFAULT_SHORTCUT,
  SHOWN,
  SUBMIT,
  installQuickEntry,
  parseQuickPrompt,
  quickEntryHtml,
  quickEntryShortcut,
  shortcutLabel,
};
