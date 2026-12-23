import { canvasFrameHtml, CANVAS_FRAME_CSP } from "@locus/shared";
import { expect, test, type Page } from "@playwright/test";

const font = "d09GMgABAAAAAA==";
let asked: Array<{ content: string; instruction: string; screenshotBase64?: string }> = [];

/** Stands in for the control plane: Studio drafts and components survive a page reload. */
async function studioServer(page: Page) {
  let workspace: { revision: string } | null = null;
  let components: Array<{ id: string; name: string; html: string }> = [];
  let n = 0;
  await page.route("**/design/history", (r) => r.fulfill({ json: { steps: [], at: -1 } }));
  await page.route("**/design/studio", (r) => {
    if (r.request().method() === "GET") return r.fulfill({ json: { workspace } });
    const body = r.request().postDataJSON() as { revision: string };
    if ((workspace?.revision ?? "") !== body.revision)
      return r.fulfill({ status: 409, json: { error: "Another window saved this design." } });
    workspace = { ...body, revision: "r" + ++n };
    return r.fulfill({ json: { revision: workspace.revision } });
  });
  await page.route("**/api/design-components", (r) => {
    if (r.request().method() === "POST")
      components = [{ id: "c" + ++n, ...r.request().postDataJSON() }, ...components];
    return r.fulfill({ json: { components } });
  });
}
async function example(page: Page, html: string, theme = "ember") {
  await page.route("**/studio-example.html", (r) =>
    r.fulfill({ contentType: "text/html", body: html }),
  );
  await page.goto("/visual.html?screen=design-canvas&theme=" + theme + "&studioExample");
  await page.getByTestId("canvas-studio").click();
  const dialog = page.locator(".design-studio");
  return {
    dialog,
    btn: (name: string) => dialog.getByRole("button", { name, exact: true }).first(),
    frame: dialog.frameLocator("iframe").first(),
  };
}
async function reply(page: Page, changes: unknown) {
  asked = [];
  await page.route("**/workspace/inline-edit", (r) => {
    asked.push(r.request().postDataJSON());
    return r.fulfill({ json: { text: JSON.stringify(changes) } });
  });
}

test.beforeEach(async ({ page }) => {
  await studioServer(page);
  await page.route("**/api/canvas-frame*", (r) =>
    r.fulfill({
      headers: { "Content-Security-Policy": CANVAS_FRAME_CSP },
      contentType: "text/html",
      body: canvasFrameHtml(),
    }),
  );
});

test("review scoped edits in Studio before applying the board", async ({ page }) => {
  const errors: string[] = [];
  let saved = "";
  await page.route("**/workspace/file", (r) => {
    saved = r.request().postDataJSON().content;
    return r.fulfill({ json: { path: "index.html", mtime: "now" } });
  });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/workspace/inline-edit", (r) =>
    r.fulfill({
      json: {
        text: JSON.stringify([
          { id: "l1", reason: "Increase contrast", styles: { color: "red" } },
          { id: "l9", reason: "Unexpected layer", text: "Ignore me" },
        ]),
      },
    }),
  );
  await page.goto("/visual.html?screen=design-canvas&theme=ember");
  await page.getByTitle("Canvas actions", { exact: true }).click();
  await page.getByText("Open design studio").click();
  const dialog = page.locator(".design-studio");
  const btn = (name: string) => dialog.getByRole("button", { name, exact: true }).first();
  const frame = dialog.frameLocator("iframe").first();
  await frame.locator("h1").click();
  await dialog.getByLabel("Layer text").fill("Welcome");
  await dialog.getByLabel("Layer text").blur();
  await expect(frame.locator("h1")).toHaveText("Welcome");
  const png = page.waitForEvent("download");
  await btn("Export PNG").click();
  expect((await png).suggestedFilename()).toMatch(/png$/);
  await dialog.getByLabel("AI lock").selectOption("everything");
  await dialog.getByPlaceholder("Describe a change…").fill("Make it clearer");
  await btn("Preview").click();
  await expect(dialog.getByText(/everything locked/)).toBeVisible();
  await expect(btn("Apply selected")).toBeDisabled();
  await btn("Reject all").click();
  await dialog.getByLabel("AI lock").selectOption("");
  await btn("Preview").click();
  await expect(dialog.getByText("Outside selection")).toBeVisible();
  await btn("Apply selected").click();
  await expect(frame.locator("h1")).toHaveCSS("color", "rgb(255, 0, 0)");
  await btn("Devices").click();
  await btn("Fit").click();
  await expect(dialog.locator("iframe")).toHaveCount(3);
  await btn("Undo").click();
  await expect(frame.locator("h1")).not.toHaveCSS("color", "rgb(255, 0, 0)");
  await btn("Redo").click();
  await expect(frame.locator("h1")).toHaveCSS("color", "rgb(255, 0, 0)");
  expect(saved).toBe("");
  await btn("Apply board").click();
  await expect(dialog).toHaveCount(0);
  expect(saved).toContain("Welcome");
  expect(saved).toContain("color: red");
  expect(saved).not.toContain("Ignore me");
  expect(errors).toEqual([]);
});

test("drag a layer, create a board and navigate a prototype", async ({ page }) => {
  await page.goto("/visual.html?screen=design-canvas&theme=paper");
  await page.getByTitle("Canvas actions", { exact: true }).click();
  await page.getByText("Open design studio").click();
  const dialog = page.locator(".design-studio");
  const btn = (name: string) => dialog.getByRole("button", { name, exact: true }).first();
  const frame = dialog.frameLocator("iframe").first();
  await frame.locator("h1").click();
  const handle = btn("Drag move");
  await expect(handle).toBeVisible();
  const box = (await handle.boundingBox())!;
  await page.mouse.move(box.x + 5, box.y + 5);
  await page.mouse.down();
  await page.mouse.move(box.x + 31, box.y + 5, { steps: 5 });
  await page.mouse.up();
  await expect(frame.locator("h1")).toHaveCSS("margin-left", "40px");
  await page.keyboard.press("Control+k");
  await dialog.getByLabel("Search commands").fill("Duplicate");
  await btn("Duplicate artboard").click();
  await expect(dialog.locator("iframe")).toHaveCount(2);
  await btn("Original").click();
  await frame.locator("h1").click();
  await dialog.getByRole("combobox", { name: "Link to" }).selectOption("1");
  await btn("Close").click();
  await expect(dialog).toHaveCount(0);
  await page.reload();
  await page.getByTitle("Canvas actions", { exact: true }).click();
  await page.getByText("Open design studio").click();
  await expect(dialog.locator("iframe")).toHaveCount(2);
  await expect(frame.locator("h1")).toHaveCSS("margin-left", "40px");
  await btn("Prototype").click();
  await frame.locator("h1").click();
  await expect(btn("Original copy")).toHaveAttribute("aria-pressed", "true");
});

test("runs draft scripts only inside the isolated live preview and retains boards on external edits", async ({
  page,
}) => {
  let html = '<html><body><button onclick="this.textContent=123">Try it</button></body></html>';
  await page.route("**/studio-example.html", (r) =>
    r.fulfill({ contentType: "text/html", body: html }),
  );

  await page.goto("/visual.html?screen=design-canvas&theme=ember&studioExample");
  const open = async () => {
    await page.getByTitle("Canvas actions", { exact: true }).click();
    await page.getByText("Open design studio").click();
  };
  await open();
  const dialog = page.locator(".design-studio");
  const frame = dialog.frameLocator("iframe").first();
  await frame.getByText("Try it").click();
  await expect(frame.getByText("Try it")).toBeVisible();
  await dialog.getByText("Live preview", { exact: true }).click();
  await expect(dialog.locator("iframe").first()).not.toHaveAttribute(
    "sandbox",
    /allow-same-origin/,
  );
  const live = frame.frameLocator("iframe");
  await live.getByText("Try it").press("Enter");
  await expect(live.getByText("123")).toBeVisible();
  await dialog.getByText("Close", { exact: true }).click();
  await expect(dialog).toHaveCount(0);
  html = "<p>Updated outside Studio</p>";
  await page.reload();
  await open();
  await expect(dialog.locator("iframe")).toHaveCount(2);
  await expect(frame.getByText("Try it")).toBeVisible();
  await expect(
    dialog.frameLocator("iframe").last().getByText("Updated outside Studio"),
  ).toBeVisible();
});

const page1 = `<!doctype html><html lang="en"><head><title>Kit</title><style>
:root{--gap:12px}
@font-face{font-family:Kit;src:url(fonts/kit.woff2)}
h1{font-family:Kit,serif;color:rgb(10,20,30);font-size:52px}
.hero{min-height:100vh}
</style></head><body><section class="hero"><h1>Hello</h1><img alt="" src="assets/hero.png"><p>Para</p></section><div style="height:1500px">Tall</div></body></html>`;

test("shows rendered styles, keeps undo through a colour drag and edits from the keyboard", async ({
  page,
}) => {
  const { dialog, btn, frame } = await example(page, page1);
  await frame.locator("h1").click();
  await expect(dialog.getByLabel("font-size", { exact: true })).toHaveValue("52px");
  const swatch = dialog.getByLabel("Text colour", { exact: true });
  await expect(swatch).toHaveValue("#0a141e");

  await frame.locator("h1").dblclick();
  await page.keyboard.type("Edited");
  await page.keyboard.press("Enter");
  await expect(frame.locator("h1")).toHaveText("Edited");
  await swatch.evaluate(async (el: HTMLInputElement) => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    for (let i = 16; i < 46; i++) {
      set.call(el, "#0000" + i.toString(16));
      el.dispatchEvent(new Event("input", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 20));
    }
  });
  // The colour shows at once and is saved after a short pause.
  await expect(frame.locator("h1")).toHaveAttribute("style", /^color: (#00002d|rgb\(0, 0, 45\));$/);
  await btn("Undo").click();
  await expect(frame.locator("h1")).toHaveCSS("color", "rgb(10, 20, 30)");
  await expect(frame.locator("h1")).toHaveText("Edited");
  await btn("Undo").click();
  await expect(frame.locator("h1")).toHaveText("Hello");
  await expect(btn("Undo")).toBeDisabled();

  await frame.locator("p").click();
  for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Shift+ArrowRight");
  await expect(frame.locator("p")).toHaveCSS("margin-left", "13px");
  // Picking another layer straight after a nudge must not move that one instead.
  await page.keyboard.press("ArrowRight");
  await btn("hero").click();
  await expect(frame.locator("p")).toHaveCSS("margin-left", "14px");
  await expect(frame.locator("section")).toHaveCSS("margin-left", "0px");
  await frame.locator("p").click();
  await page.keyboard.press("ControlOrMeta+d");
  await expect(frame.locator("p")).toHaveCount(2);
  await page.keyboard.press("ControlOrMeta+c");
  await page.keyboard.press("ControlOrMeta+v");
  await expect(frame.locator("p")).toHaveCount(3);
  await page.keyboard.press("Delete");
  await expect(frame.locator("p")).toHaveCount(2);
  await frame.locator("h1").click();
  await page.keyboard.press("Shift+Enter");
  await expect(btn("hero")).toHaveAttribute("aria-pressed", "true");

  await btn("Layers").focus();
  await page.keyboard.press("Tab");
  await expect(btn("Properties")).toBeFocused();
  await page.keyboard.press("Space");
  await expect(btn("Properties")).toHaveAttribute("aria-pressed", "false");
});

test("loads the design's own files and shows the whole page", async ({ page }) => {
  const requested: string[] = [];
  await page.route("**/canvas-files/**", (r) => {
    requested.push(new URL(r.request().url()).pathname.split("/canvas-files/")[1]!);
    return r.request().url().endsWith("png")
      ? r.fulfill({ path: "public/mascot.png" })
      : r.fulfill({ body: Buffer.from(font, "base64"), contentType: "font/woff2" });
  });
  const { dialog, frame } = await example(page, page1);
  await expect
    .poll(() => frame.locator("img").evaluate((el: HTMLImageElement) => el.naturalWidth))
    .toBeGreaterThan(0);
  expect(requested).toEqual(expect.arrayContaining(["assets/hero.png", "fonts/kit.woff2"]));
  // 100vh stays one window tall while the board grows around it.
  const hero = await frame.locator(".hero").evaluate((el) => el.getBoundingClientRect().height);
  const board = await dialog
    .locator(".studio-frame")
    .evaluate((el) => (el as HTMLElement).offsetHeight);
  expect(hero).toBeGreaterThanOrEqual(860);
  expect(board).toBeGreaterThanOrEqual(hero + 1500);
  const scrolls = await frame
    .locator("html")
    .evaluate((el) => el.scrollHeight > el.ownerDocument.defaultView!.innerHeight + 1);
  expect(scrolls).toBe(false);
});

test("keeps responsive fixes on their own screen size and checks them before accepting", async ({
  page,
}) => {
  await reply(page, [
    { id: "l2", reason: "Smaller phone title", responsive: { phone: { "font-size": "20px" } } },
    { id: "l4", reason: "Everywhere", styles: { "font-size": "9px" } },
  ]);
  const { dialog, btn, frame } = await example(page, page1);
  await btn("Fix responsive layout").click();
  await expect(dialog.getByText("Would change every screen size")).toBeVisible();
  await expect(dialog.getByText(/Checks at 1440px: fixes 0, adds 0/)).toBeVisible();
  await btn("Apply selected").click();
  await expect(frame.locator("h1")).toHaveCSS("font-size", "52px");
  await btn("Devices").click();
  await expect(frame.locator("h1")).toHaveCSS("font-size", "20px");
  await expect(dialog.frameLocator("iframe").nth(2).locator("h1")).toHaveCSS("font-size", "52px");

  const layers = JSON.parse(asked[0]!.content) as Array<{ id: string; css: { color: string } }>;
  expect(layers.find((row) => row.id === "l2")!.css.color).toBe("rgb(10, 20, 30)");
  expect(asked[0]!.instruction).toContain("--gap: 12px");
  expect(asked[0]!.screenshotBase64).toBeUndefined();
  await btn("Critique this board").click();
  await expect.poll(() => asked.length).toBe(2);
  expect(asked[1]!.screenshotBase64).toMatch(/^iVBOR/);
});

test("runs checks, edits tokens and hands work to the agent", async ({ page }) => {
  let saved = "";
  await page.route("**/workspace/file", (r) => {
    saved = r.request().postDataJSON().content;
    return r.fulfill({ json: { path: "index.html", mtime: "now" } });
  });
  await page.route("**/workspace/inline-edit", (r) =>
    r.fulfill({ status: 400, json: { error: "Inline edits need a provider." } }),
  );
  const { dialog, btn, frame } = await example(
    page,
    page1.replace("<p>", '<p style="color:#ddd;background:#fff">'),
  );
  await dialog.getByRole("tab", { name: "Checks" }).click();
  await dialog.getByText(/Text contrast/).click();
  await expect(btn("Para")).toHaveAttribute("aria-pressed", "true");
  await dialog.getByRole("tab", { name: "Tokens" }).click();
  await dialog.getByLabel("--gap", { exact: true }).fill("30px");
  await btn("Apply").click();
  await expect(btn("Undo")).toBeEnabled();
  await dialog.getByRole("tab", { name: "Design" }).click();
  await frame.locator("h1").click();
  await dialog.getByPlaceholder("Describe a change…").fill("Make it calmer");
  await btn("Preview").click();
  await expect(dialog.getByText(/Inline edits need a provider/)).toBeVisible();
  await btn("Apply board & ask the agent instead").click();
  await expect(dialog).toHaveCount(0);
  expect(saved).toContain("--gap:30px");
});

test("the canvas toolbar's own checks run on an ordinary page", async ({ page }) => {
  await page.setViewportSize({ width: 2200, height: 1000 });
  await page.route("**/studio-example.html", (r) =>
    r.fulfill({ contentType: "text/html", body: "<html><body><h1>Hello</h1></body></html>" }),
  );
  await page.goto("/visual.html?screen=design-canvas&theme=ember&studioExample");
  await page.getByTestId("design-panel-checks").click();
  await expect(page.getByText("The <html> element has no lang attribute.")).toBeVisible();
});

test("moves a draft from browser storage to the server once it is saved", async ({ page }) => {
  await page.goto("/visual.html?screen=design-canvas&theme=ember");
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve) => {
      const open = indexedDB.open("locus.design-studio", 1);
      open.onupgradeneeded = () => open.result.createObjectStore("workspaces");
      open.onsuccess = () => resolve(open.result);
    });
    const html = "<html><body><h1>Hello</h1></body></html>";
    const board = { name: "Kept", html, x: 40, y: 50, width: 1440, links: {} };
    const tx = db.transaction("workspaces", "readwrite");
    tx.objectStore("workspaces").put(
      { source: html, boards: [board], index: 0, scale: 0.5, revision: "browser" },
      "d1",
    );
    await new Promise((resolve) => (tx.oncomplete = resolve));
    db.close();
    localStorage.setItem("locus.studio.d1", JSON.stringify([{ name: "Early", html }]));
    localStorage.setItem("locus.studio.components", JSON.stringify([{ name: "Card", html }]));
  });
  await page.getByTestId("canvas-studio").click();
  const dialog = page.locator(".design-studio");
  await expect(dialog.getByText("Kept", { exact: true })).toBeVisible();
  await expect(dialog.getByText("Saved", { exact: true })).toBeVisible();
  await page.evaluate(() => indexedDB.deleteDatabase("locus.design-studio"));
  expect(await page.evaluate(() => localStorage.getItem("locus.studio.d1"))).toBeNull();
  await page.reload();
  await page.getByTestId("canvas-studio").click();
  await expect(dialog.getByText("Kept", { exact: true })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Restore Early" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Insert Card" })).toBeVisible();
});
