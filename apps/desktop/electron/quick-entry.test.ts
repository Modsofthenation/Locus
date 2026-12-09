import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

const desktopRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
type Listener = (...args: unknown[]) => void;

const quick = createRequire(import.meta.url)("./quick-entry.cjs") as {
  CANCEL: string;
  DEFAULT_SHORTCUT: string;
  SHOWN: string;
  SUBMIT: string;
  parseQuickPrompt: (raw: unknown) => string;
  quickEntryHtml: (shortcut: string | undefined, platform?: string) => string;
  quickEntryShortcut: (env: Record<string, string | undefined>) => string | undefined;
  shortcutLabel: (accelerator: string | undefined, platform?: string) => string;
  installQuickEntry: (opts: Record<string, unknown>) => {
    open: () => void;
    toggle: () => void;
    registerShortcut: () => boolean;
    accelerator: () => string | undefined;
    destroy: () => void;
  };
};

describe("quick entry helpers", () => {
  it("trims and caps the prompt", () => {
    expect(quick.parseQuickPrompt("  hi  ")).toBe("hi");
    expect(quick.parseQuickPrompt(42)).toBe("");
    expect(quick.parseQuickPrompt("x".repeat(30_000))).toHaveLength(20_000);
  });

  it("reads the shortcut from the environment", () => {
    expect(quick.quickEntryShortcut({})).toBe(quick.DEFAULT_SHORTCUT);
    expect(quick.quickEntryShortcut({ LOCUS_QUICK_CHAT_SHORTCUT: "off" })).toBeUndefined();
    expect(quick.quickEntryShortcut({ LOCUS_QUICK_CHAT_SHORTCUT: "  " })).toBeUndefined();
    expect(quick.quickEntryShortcut({ LOCUS_QUICK_CHAT_SHORTCUT: "Alt+Q" })).toBe("Alt+Q");
  });

  it("labels the shortcut per platform", () => {
    expect(quick.shortcutLabel("CommandOrControl+Alt+Space", "darwin")).toBe("⌘⌥Space");
    expect(quick.shortcutLabel("CommandOrControl+Alt+Space", "linux")).toBe("Ctrl+Alt+Space");
    expect(quick.shortcutLabel(undefined)).toBe("");
  });

  it("builds a locked-down page that escapes the shortcut", () => {
    const html = quick.quickEntryHtml("<b>", "linux");
    expect(html).toContain("default-src 'none'");
    expect(html).toContain("&lt;b&gt;");
    expect(html).not.toContain("<b>");
    expect(quick.quickEntryHtml(undefined)).not.toContain("toggles");
  });

  it("keeps preload channels aligned", () => {
    const preload = readFileSync(join(desktopRoot, "electron/quick-entry-preload.cjs"), "utf8");
    for (const channel of [quick.SUBMIT, quick.CANCEL, quick.SHOWN]) {
      expect(preload).toContain(`"${channel}"`);
    }
  });

  it("ships its preload in the packaged app", () => {
    const pkg = JSON.parse(readFileSync(join(desktopRoot, "package.json"), "utf8")) as {
      build: { files: string[] };
    };
    expect(pkg.build.files).toContain("electron/**/*.cjs");
  });
});

describe("installQuickEntry", () => {
  function setup(opts: { register?: boolean; shortcut?: string | null } = {}) {
    const handlers = new Map<string, Listener>();
    const winHandlers = new Map<string, Listener>();
    const sent: string[] = [];
    let visible = false;
    const win = {
      isDestroyed: () => false,
      isVisible: () => visible,
      show: vi.fn(() => {
        visible = true;
      }),
      hide: vi.fn(() => {
        visible = false;
      }),
      focus: vi.fn(),
      center: vi.fn(),
      destroy: vi.fn(),
      setPosition: vi.fn(),
      setAlwaysOnTop: vi.fn(),
      setVisibleOnAllWorkspaces: vi.fn(),
      loadURL: vi.fn(() => Promise.resolve()),
      on: (event: string, fn: Listener) => winHandlers.set(event, fn),
      webContents: {
        send: (channel: string) => sent.push(channel),
        setWindowOpenHandler: vi.fn(),
        on: vi.fn(),
      },
    };
    const created: unknown[] = [];
    const globalShortcut = {
      register: vi.fn((_accel: string, _fn: () => void) => opts.register ?? true),
      unregister: vi.fn(),
    };
    const onSubmit = vi.fn();
    const api = quick.installQuickEntry({
      electron: {
        BrowserWindow: function BrowserWindow(options: unknown) {
          created.push(options);
          return win;
        },
        globalShortcut,
        screen: {
          getCursorScreenPoint: () => ({ x: 0, y: 0 }),
          getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1640, height: 1000 } }),
        },
      },
      ipcMain: { on: (channel: string, fn: Listener) => handlers.set(channel, fn) },
      preload: "preload.cjs",
      onSubmit,
      platform: "linux",
      shortcut: "shortcut" in opts ? opts.shortcut : "CommandOrControl+Alt+Space",
    });
    return { api, handlers, winHandlers, win, created, sent, globalShortcut, onSubmit };
  }

  it("opens one sandboxed window near the top of the screen and reuses it", () => {
    const { api, win, created, sent } = setup();
    api.open();
    api.open();
    expect(created).toHaveLength(1);
    const options = created[0] as { webPreferences: Record<string, unknown> };
    expect(options.webPreferences).toMatchObject({
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      preload: "preload.cjs",
    });
    expect(win.setPosition).toHaveBeenCalledWith(500, 250);
    expect(win.show).toHaveBeenCalled();
    expect(sent).toContain(quick.SHOWN);
  });

  it("submits only from its own window and hides first", () => {
    const { api, handlers, win, onSubmit } = setup();
    api.open();
    handlers.get(quick.SUBMIT)!({ sender: {} }, "spoofed");
    expect(onSubmit).not.toHaveBeenCalled();
    handlers.get(quick.SUBMIT)!({ sender: win.webContents }, "  fix the build ");
    expect(win.hide).toHaveBeenCalled();
    expect(onSubmit).toHaveBeenCalledWith("fix the build");
  });

  it("hides on cancel and on blur", () => {
    const { api, handlers, winHandlers, win } = setup();
    api.open();
    handlers.get(quick.CANCEL)!({ sender: win.webContents });
    expect(win.isVisible()).toBe(false);
    api.open();
    winHandlers.get("blur")!();
    expect(win.isVisible()).toBe(false);
  });

  it("toggles from the global shortcut and unregisters on destroy", () => {
    const { api, globalShortcut, win } = setup();
    expect(api.registerShortcut()).toBe(true);
    expect(api.accelerator()).toBe("CommandOrControl+Alt+Space");
    const toggle = globalShortcut.register.mock.calls[0]![1];
    toggle();
    expect(win.isVisible()).toBe(true);
    toggle();
    expect(win.isVisible()).toBe(false);
    api.destroy();
    expect(globalShortcut.unregister).toHaveBeenCalledWith("CommandOrControl+Alt+Space");
  });

  it("reports no accelerator when the shortcut is taken or off", () => {
    const vi1 = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const taken = setup({ register: false });
    expect(taken.api.registerShortcut()).toBe(false);
    expect(taken.api.accelerator()).toBeUndefined();
    const off = setup({ shortcut: null });
    expect(off.api.registerShortcut()).toBe(false);
    expect(off.globalShortcut.register).not.toHaveBeenCalled();
    vi1.mockRestore();
  });
});
