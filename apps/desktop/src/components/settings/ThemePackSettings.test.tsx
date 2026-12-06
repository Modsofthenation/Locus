import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { customThemeFromInput, exportThemePack, type ThemePack } from "@locus/shared";
import { ThemePackSettings } from "./ThemePackSettings";

const download = vi.hoisted(() => vi.fn());
vi.mock("@/lib/chatExport", () => ({ downloadTextFile: download }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function setControl(el: HTMLTextAreaElement | HTMLSelectElement, value: string) {
  const prototype =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLSelectElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(el, value);
  el.dispatchEvent(
    new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }),
  );
}

function button(host: HTMLElement, label: string): HTMLButtonElement {
  const found = [...host.querySelectorAll("button")].find((b) => b.textContent === label);
  if (!found) throw new Error(`No button ${label}`);
  return found;
}

const night = customThemeFromInput({
  name: "Harbour night",
  scheme: "dark",
  colors: { bg: "#0f1720", text: "#e6edf3", accent: "#22c3d6" },
});
const day = customThemeFromInput(
  {
    name: "Harbour day",
    scheme: "light",
    colors: { bg: "#f7fafc", text: "#102030", accent: "#0b6f7c" },
  },
  { taken: [night.id] },
);

describe("ThemePackSettings", () => {
  let host: HTMLDivElement;
  let root: Root;
  let onPreview: ReturnType<typeof vi.fn<(pack: ThemePack) => void>>;

  beforeEach(() => {
    download.mockReset();
    onPreview = vi.fn<(pack: ThemePack) => void>();
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root.render(<ThemePackSettings themes={[night, day]} onPreview={onPreview} />);
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  function paste(text: string) {
    act(() => setControl(host.querySelector("textarea")!, text));
    act(() => button(host, "Preview import").click());
  }

  it("previews a Locus pack and a theme from another app", () => {
    paste(exportThemePack("Harbour", [night, day]));
    expect(onPreview).toHaveBeenLastCalledWith(
      expect.objectContaining({ name: "Harbour", variants: expect.any(Array) }),
    );
    expect(onPreview.mock.lastCall![0].variants).toHaveLength(2);

    paste(
      JSON.stringify({
        name: "Campbell",
        background: "#0C0C0C",
        foreground: "#CCCCCC",
        black: "#0C0C0C",
        blue: "#3B78FF",
        purple: "#B4009E",
      }),
    );
    const pack = onPreview.mock.lastCall![0];
    expect(pack.name).toBe("Campbell");
    expect(pack.variants[0]).toMatchObject({ colors: { bg: "#0c0c0c" } });
    expect(host.querySelector("[role='alert']")).toBeNull();

    paste("hello: world");
    expect(host.querySelector("[role='alert']")?.textContent).toMatch(/Not a theme/);
  });

  it("exports the selected theme as CSS variables or a VS Code theme", () => {
    const select = host.querySelector("select")!;
    act(() => setControl(select, "css"));
    const exportButton = button(host, "Export theme");
    expect(exportButton.disabled).toBe(true);
    const boxes = host.querySelectorAll<HTMLInputElement>("input[type='checkbox']");
    act(() => boxes[0]!.click());
    act(() => exportButton.click());
    expect(download).toHaveBeenLastCalledWith(
      expect.stringContaining("--locus-bg: #0f1720;"),
      "harbour-night.css",
      "text/css",
    );

    act(() => setControl(select, "vscode"));
    act(() => button(host, "Export theme").click());
    const [json, filename] = download.mock.lastCall as [string, string];
    expect(filename).toBe("harbour-night-color-theme.json");
    expect(JSON.parse(json)).toMatchObject({
      type: "dark",
      colors: { "editor.background": "#0f1720" },
    });

    act(() => boxes[1]!.click());
    expect(button(host, "Export theme").disabled).toBe(true);
    expect(host.textContent).toContain("Select one theme for this format.");
    act(() => setControl(select, "pack"));
    act(() => button(host, "Export selected variants").click());
    expect(download).toHaveBeenLastCalledWith(
      expect.stringContaining('"version": 2'),
      "locus-theme-pack.json",
      "application/json",
    );
  });
});
