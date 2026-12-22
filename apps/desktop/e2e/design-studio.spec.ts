import { canvasFrameHtml, CANVAS_FRAME_CSP } from "@locus/shared";
import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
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
  await page.route("**/design/history", (r) => r.fulfill({ json: { steps: [], at: -1 } }));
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
  await page.route("**/design/history", (r) => r.fulfill({ json: { steps: [], at: -1 } }));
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

  await page.route("**/design/history", (r) => r.fulfill({ json: { steps: [], at: -1 } }));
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
