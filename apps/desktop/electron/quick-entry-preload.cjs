const { contextBridge, ipcRenderer } = require("electron");

// Keep these in sync with electron/quick-entry.cjs.
// Sandboxed preloads cannot require sibling files.
const SUBMIT = "locus:quick-entry-submit";
const CANCEL = "locus:quick-entry-cancel";
const SHOWN = "locus:quick-entry-shown";

contextBridge.exposeInMainWorld("locusQuickEntry", {
  /** Start a quick chat with this prompt (empty opens a blank one). */
  submit(prompt) {
    ipcRenderer.send(SUBMIT, String(prompt ?? ""));
  },
  /** Close the box without starting anything. */
  cancel() {
    ipcRenderer.send(CANCEL);
  },
  /** The box was shown again: clear and focus the prompt. */
  onShown(callback) {
    const listener = () => callback();
    ipcRenderer.on(SHOWN, listener);
    return () => ipcRenderer.removeListener(SHOWN, listener);
  },
});
