import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

const THEMES = ["ember", "paper"] as const;
const SCREENS = [
  "new-agent",
  "new-automation",
  "empty-hero",
  "rail",
  "sidebar",
  "confirm",
  "prompt",
  "toast",
  "appearance",
  "design-empty",
  "ide-empty",
  "settings-providers",
  "feedback",
  "shortcuts",
  "chat",
  "empty-hint",
  "splitter",
] as const;
const EXTRA_THEMES = ["midnight", "contrast"] as const;
const EXTRA_SCREENS = ["confirm", "appearance"] as const;

function shotTarget(page: Page, screen: (typeof SCREENS)[number]) {
  if (screen === "rail") return page.locator(".side-rail");
  if (screen === "sidebar") return page.locator(".sidebar");
  if (screen === "empty-hero" || screen === "design-empty" || screen === "ide-empty") {
    return page.locator(".empty-hero");
  }
  if (screen === "toast") return page.locator(".app-notice");
  if (screen === "appearance") return page.locator(".appearance-layout");
  if (screen === "settings-providers") return page.locator(".settings-page");
  if (screen === "feedback") return page.locator("[data-testid='visual-feedback']");
  if (screen === "shortcuts") return page.locator("[data-testid='palette-shortcuts']");
  if (screen === "chat") return page.locator("[data-testid='visual-chat']");
  if (screen === "empty-hint") return page.locator("[data-testid='visual-empty-hint']");
  if (screen === "splitter") return page.locator("[data-testid='visual-splitter']");
  return page.locator(".modal");
}

async function openScreen(page: Page, screen: string, theme: string) {
  await page.clock.setFixedTime(new Date("2026-03-01T08:00:00.000Z"));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(`/visual.html?screen=${screen}&theme=${theme}`);
  await page.locator("html[data-visual-ready]").waitFor();
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  await expect.poll(() => page.evaluate(() => document.fonts.check("16px Outfit"))).toBe(true);
}

test.describe("visual regression", () => {
  for (const theme of THEMES) {
    for (const screen of SCREENS) {
      test(`${screen} ${theme}`, async ({ page }) => {
        await openScreen(page, screen, theme);
        await expect(shotTarget(page, screen)).toHaveScreenshot(`${screen}-${theme}.png`);
      });
    }

    test(`new-automation schedule menu ${theme}`, async ({ page }) => {
      await openScreen(page, "new-automation", theme);
      await page.locator('[aria-label="Schedule"], [aria-label^="Schedule: "]').click();
      await page.locator(".menu-pop.placed").waitFor();
      await expect(page).toHaveScreenshot(`new-automation-schedule-${theme}.png`);
    });
  }

  for (const theme of EXTRA_THEMES) {
    for (const screen of EXTRA_SCREENS) {
      test(`${screen} ${theme}`, async ({ page }) => {
        await openScreen(page, screen, theme);
        await expect(shotTarget(page, screen)).toHaveScreenshot(`${screen}-${theme}.png`);
      });
    }
  }

  test("reviews keeps activity, setup, and troubleshooting in separate views", async ({ page }) => {
    await openScreen(page, "reviews", "ember");
    const activity = page.getByRole("region", { name: "Review activity" });
    const reviewers = page.getByRole("region", { name: "Slack reviewers" });
    const diagnostics = page.getByRole("region", { name: "Review diagnostics" });
    const nav = page.getByRole("navigation", { name: "Reviews" });

    await expect(activity.getByRole("link", { name: "acme/api#490" })).toBeVisible();
    await expect(reviewers).toBeHidden();
    await expect(diagnostics).toBeHidden();

    await nav.getByRole("button", { name: "Reviewers" }).click();
    await expect(activity).toBeHidden();
    await expect(reviewers.getByRole("button", { name: "Add reviewer" })).toBeVisible();
    await expect(
      reviewers
        .getByTestId("slack-reviewer-r1")
        .getByRole("button", { name: "Run now", exact: true }),
    ).toBeVisible();
    // Each card shows its live status and numbers without opening it.
    const card = reviewers.getByTestId("slack-reviewer-r1");
    await expect(card.getByTestId("slack-reviewer-live-r1")).toContainText("Reviewing");
    await expect(card.getByTestId("slack-reviewer-tile-precision")).toContainText("88%");
    await expect(card.getByRole("meter")).toBeVisible();
    await expect(reviewers.getByTestId("slack-reviewers-summary")).toContainText("Web reviews");

    await reviewers.getByRole("button", { name: /^API reviews/ }).click();
    const tabs = card.getByRole("tablist");
    await expect(tabs.getByRole("tab", { name: "Overview" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await tabs.getByRole("tab", { name: "Setup" }).click();
    await expect(reviewers.getByRole("button", { name: "Review now" })).toBeVisible();
    await tabs.getByRole("tab", { name: "Behaviour" }).click();
    await expect(reviewers.getByText("Triggers and filters", { exact: true })).toBeVisible();
    await expect(reviewers.getByText("Skip draft PRs", { exact: true })).toBeHidden();
    await reviewers.getByText("Triggers and filters", { exact: true }).click();
    await expect(reviewers.getByText("Skip draft PRs", { exact: true })).toBeVisible();

    await nav.getByRole("button", { name: "Diagnostics" }).click();
    await expect(reviewers).toBeHidden();
    await expect(diagnostics.getByText(/^Polling · Fixed/)).toBeVisible();
    await expect(diagnostics.getByText("Live logs", { exact: true })).toBeVisible();
  });

  test("reviews open as a chat that starts at its newest message", async ({ page }) => {
    await openScreen(page, "reviews", "ember");
    await page
      .getByRole("navigation", { name: "Reviews" })
      .getByRole("button", { name: "Chats" })
      .click();
    const chats = page.getByRole("region", { name: "Review chats" });
    await chats.getByRole("button", { name: /^acme\/api#482/ }).click();
    const thread = chats.getByTestId("review-chat-thread");
    await expect(thread.getByText("Explored 1 file, 1 search")).toBeAttached();
    await expect(thread.getByText(/^Yes\. Mount it on/)).toBeInViewport();
    await thread.getByText("Raw findings (JSON)").click();
    await expect(thread.getByText('"verdict":"comment"')).toBeVisible();
    await expect(chats.getByLabel("Ask about this review")).toBeVisible();
  });

  test("More keeps the focused section visible on a short window", async ({ page }) => {
    await page.setViewportSize({ width: 700, height: 460 });
    await openScreen(page, "rail", "ember");
    const trigger = page.locator(".rail-more summary");
    await trigger.focus();
    await page.keyboard.press("ArrowDown");

    const menu = page.getByRole("menu");
    await expect(menu.getByRole("menuitem", { name: "Switch to Lite UI" })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(menu.getByRole("menuitem", { name: /^IDE/ })).toBeFocused();
    await page.keyboard.press("End");
    const docker = menu.getByRole("menuitem", { name: /^Docker/ });
    await expect(docker).toBeFocused();
    await expect(docker).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(trigger).toBeFocused();
  });

  test("browse-all themes group by family", async ({ page }) => {
    await openScreen(page, "appearance", "ember");
    await page.getByRole("button", { name: /Browse all \d+ themes/ }).click();
    await expect(page.locator("[data-testid='theme-family-dark']")).toBeVisible();
    await expect(page.locator("[data-testid='theme-family-light']")).toBeVisible();
    await expect(page.locator("[data-testid='theme-family-contrast']")).toBeVisible();
    await expect(page.locator("[data-testid='theme-family-gradient']")).toBeVisible();
  });

  test("style filters preview and apply the new themes", async ({ page }) => {
    await openScreen(page, "appearance-generated", "ember");
    const root = page.locator("html");
    const preview = page.locator(".theme-preview");

    await page.getByTestId("theme-filter-textile").click();
    await expect(page.locator(".theme-card")).toHaveCount(3);
    await page.getByRole("button", { name: /^Selvedge/ }).click();
    await expect(root).toHaveAttribute("data-theme", "selvedge");
    await expect(root).toHaveCSS("color-scheme", "dark");

    await page.getByTestId("theme-filter-porcelain").click();
    await expect(page.locator(".theme-card")).toHaveCount(3);
    const delft = page.getByRole("button", { name: /^Delft/ });
    await delft.focus();
    await expect(preview).toHaveAttribute("data-theme", "delft");
    await expect(preview.locator(".empty-composer")).toHaveCSS("border-top-style", "double");
    await expect(root).toHaveAttribute("data-theme-style", "textile");

    await delft.press("Enter");
    await expect(root).toHaveAttribute("data-theme-style", "porcelain");
    await expect(root).toHaveCSS("color-scheme", "light");
    await expect(delft).toHaveAttribute("aria-pressed", "true");
  });

  test("mixes styles, audits rendered contrast, and applies only on save", async ({ page }) => {
    await openScreen(page, "appearance-generated", "ember");
    const root = page.locator("html");
    const applied = await root.getAttribute("data-theme");
    await page.getByTestId("theme-filter-generated").click();
    await page.getByTestId("theme-new").click();
    const preview = page.getByTestId("theme-preview");
    await page.getByLabel("Component style").selectOption("porcelain");
    await page.getByLabel("Palette", { exact: true }).selectOption("nightbus");
    await page.getByLabel("Typography preset").selectOption("terminal");
    await page.getByLabel("Muted text", { exact: true }).fill("#9a9a9a");
    await page.getByLabel("Backdrop", { exact: true }).selectOption("gradient");
    await page.getByLabel("Strength", { exact: true }).press("End");
    const backdropPair = page.getByRole("listitem").filter({ hasText: "Muted text on backdrop" });
    await expect(preview).toHaveCSS("background-image", /linear-gradient/);
    await expect(backdropPair).toContainText("needs 4.5:1");

    await page.getByLabel("Effects preset").selectOption("quiet");
    await expect(backdropPair).toHaveCount(0);
    await expect(preview).toHaveAttribute("data-theme-style", "porcelain");
    await expect(preview).toHaveCSS("background-color", "rgb(17, 22, 25)");
    await expect(preview.locator(".empty-composer")).toHaveCSS("border-top-style", "double");
    await expect(preview.locator("h2")).toHaveCSS("font-family", /IBM Plex Mono/);
    await expect(root).toHaveAttribute("data-theme", applied!);
    await expect(preview.locator(".theme-preview-stage")).toHaveCSS("background-image", "none");

    await page.getByLabel("Text on accent", { exact: true }).fill("#f8dd58");
    await expect(
      page.getByRole("listitem").filter({ hasText: "Primary button on hover" }),
    ).toContainText("1.00:1");
    await page.getByLabel("Focus ring", { exact: true }).first().fill("#111619");
    await expect(
      page.getByRole("listitem").filter({ hasText: "Keyboard focus ring" }),
    ).toContainText("1.00:1");

    await page.getByLabel("Terminal background", { exact: true }).fill("#112233");
    await page.getByLabel("Terminal text", { exact: true }).fill("#112233");
    const terminal = page.getByRole("listitem").filter({ hasText: "Terminal text" });
    await expect(terminal).toContainText("1.00:1");
    await terminal.getByRole("button", { name: /Use #/ }).click();
    await expect(terminal).toHaveCount(0);

    await page.getByLabel("Effects preset").selectOption("style");
    await page.getByLabel(/Add a PNG, JPEG, or WebP/).setInputFiles({
      name: "backdrop.png",
      mimeType: "image/png",
      buffer: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aMkoAAAAASUVORK5CYII=",
        "base64",
      ),
    });
    await expect(preview).toHaveCSS("background-image", /data:image\/png/);

    await page.getByTestId("theme-editor-save").click();
    await expect(root).toHaveAttribute("data-theme", "custom-my-theme");
    await expect(root).toHaveAttribute("data-theme-style", "porcelain");
    await expect(root).toHaveCSS("color-scheme", "dark");
    await expect(root).toHaveCSS("background-image", /data:image\/png/);
    const thumbnail = page.locator('.theme-thumb[data-theme="custom-my-theme"]');
    await expect(thumbnail).toHaveCSS("background-color", "rgb(17, 22, 25)");
    await expect(thumbnail).toHaveCSS("background-image", /data:image\/png/);
    await page.getByRole("button", { name: "Edit My theme" }).click();
    await page.getByLabel("Palette", { exact: true }).selectOption("paper");
    await expect(preview).toHaveCSS("color-scheme", "light");
    await expect(root).toHaveCSS("color-scheme", "dark");
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
  });

  test("follows system appearance and previews pack variants before installing", async ({
    page,
  }) => {
    await openScreen(page, "appearance-generated", "ember");
    const root = page.locator("html");
    await page
      .getByText("Automatic themes, schedules and workspace themes", { exact: true })
      .click();
    await page.getByLabel("Light theme").selectOption("delft");
    await page.getByLabel("Dark theme").selectOption("nightbus");
    await page.getByLabel("Follow system appearance").check();
    await expect(root).toHaveAttribute("data-theme", "nightbus");
    await page.emulateMedia({ colorScheme: "light" });
    await expect(root).toHaveAttribute("data-theme", "delft");
    await page.getByLabel("Workspace", { exact: true }).selectOption("project:example");
    await page.getByLabel("Workspace accent").fill("#406080");
    await expect(root).toHaveAttribute("data-workspace-accent");
    await expect(root).toHaveCSS("--workspace-accent", "#406080");
    await page.getByRole("button", { name: "Clear accent" }).click();
    await expect(root).not.toHaveAttribute("data-workspace-accent");

    await page.getByTestId("theme-filter-generated").click();
    await page.getByText("Import and export theme packs", { exact: true }).click();
    await page.getByLabel("Or paste a theme").fill(
      JSON.stringify({
        format: "locus-theme-pack",
        version: 1,
        name: "Dawn and dusk",
        variants: [
          { name: "Dawn Variant", scheme: "light", base: "cartography" },
          { name: "Dusk Variant", scheme: "dark", base: "textile" },
        ],
      }),
    );
    await page.getByRole("button", { name: "Preview import" }).click();
    await page.getByLabel("Preview variant").selectOption("1");
    await expect(page.getByTestId("theme-preview")).toHaveAttribute("data-theme-style", "textile");
    await expect(root).toHaveAttribute("data-theme", "delft");
    await expect(page.getByRole("button", { name: /^Dusk Variant/ })).toHaveCount(0);
    await page.getByRole("button", { name: "Install 2 variants" }).click();
    await expect(page.getByRole("button", { name: /^Dusk Variant/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Dawn Variant/ })).toBeVisible();
    await expect(root).toHaveAttribute("data-theme", "delft");

    const pack = page.locator(".theme-pack");
    await pack.getByLabel("Dawn Variant (light)").check();
    await pack.getByLabel("Dusk Variant (dark)").check();
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export selected variants" }).click();
    expect((await download).suggestedFilename()).toBe("locus-theme-pack.json");
  });

  test("named buttons on feedback and shell screens", async ({ page }) => {
    for (const screen of [
      "confirm",
      "prompt",
      "toast",
      "new-agent",
      "empty-hero",
      "rail",
      "sidebar",
      "feedback",
      "shortcuts",
      "chat",
      "empty-hint",
      "splitter",
    ] as const) {
      await openScreen(page, screen, "ember");
      const unnamed = await page.locator("button").evaluateAll((buttons) =>
        buttons
          .filter((btn) => {
            const name = (
              btn.getAttribute("aria-label") ||
              btn.getAttribute("title") ||
              btn.textContent ||
              ""
            ).trim();
            return !name;
          })
          .map((btn) => btn.outerHTML.slice(0, 160)),
      );
      expect(unnamed, screen).toEqual([]);
    }
  });

  test("axe on confirm, prompt, feedback, empty hero, shortcuts, chat, empty hint, and splitter", async ({
    page,
  }) => {
    for (const screen of [
      "confirm",
      "prompt",
      "feedback",
      "empty-hero",
      "shortcuts",
      "chat",
      "empty-hint",
      "splitter",
    ] as const) {
      await openScreen(page, screen, "ember");
      const results = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa"])
        .disableRules(["region", "page-has-heading-one", "landmark-one-main", "color-contrast"])
        .analyze();
      expect(
        results.violations,
        `${screen}: ${results.violations.map((row) => row.id).join(", ")}`,
      ).toEqual([]);
    }
  });

  test("busy-dot is near-still with reduced motion", async ({ page }) => {
    await openScreen(page, "feedback", "ember");
    const duration = await page
      .locator(".ui-busy-dot")
      .evaluate((el) => getComputedStyle(el).animationDuration);
    const ms = duration.endsWith("ms")
      ? Number.parseFloat(duration)
      : Number.parseFloat(duration) * 1000;
    expect(ms).toBeLessThan(20);
  });

  for (const saved of [340, 480]) {
    test(`sidebar (${saved}px saved) never runs under the workspace on narrow windows`, async ({
      page,
    }) => {
      await page.addInitScript((width) => {
        localStorage.setItem("locus.sidebarPrefs", JSON.stringify({ width }));
      }, saved);
      for (const width of [1440, 1094, 900, 800, 700]) {
        await page.setViewportSize({ width, height: 800 });
        await openScreen(page, "sidebar", "ember");
        const box = await page.evaluate(() => {
          const app = document.querySelector(".app");
          const side = app?.children[0]?.getBoundingClientRect();
          const work = app?.children[1]?.getBoundingClientRect();
          return { side: side?.right ?? 0, work: work?.left ?? 0 };
        });
        expect(box.side, `viewport ${width}px`).toBeLessThanOrEqual(box.work + 1);
      }
    });
  }
});

test.describe("visual phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  for (const screen of [
    "confirm",
    "prompt",
    "toast",
    "feedback",
    "shortcuts",
    "empty-hint",
  ] as const) {
    test(`${screen} ember phone`, async ({ page }) => {
      await openScreen(page, screen, "ember");
      await expect(shotTarget(page, screen)).toHaveScreenshot(`${screen}-ember-phone.png`);
    });
  }
});

for (const theme of THEMES) {
  test(`chat workspace controls ${theme}`, async ({ page }, testInfo) => {
    let sends = 0;
    await page.route("**/api/**", (route) => {
      if (route.request().url().endsWith("/chat")) sends++;
      return route.fulfill({ json: [] });
    });
    if (theme === "paper") await page.setViewportSize({ width: 390, height: 800 });
    await openScreen(page, "chat-workspace", theme);
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await button("Conversation inbox").click();
    const nav = page.getByRole("navigation", { name: "Inspector views" });
    await expect(nav).toBeVisible();
    await testInfo.attach("inbox", { body: await page.screenshot(), contentType: "image/png" });
    await nav.getByRole("button", { name: "Context" }).click();
    await page
      .getByRole("navigation", { name: "Related views" })
      .getByRole("button", { name: "Trust" })
      .click();
    await expect(page.getByText("Objective", { exact: true })).toBeVisible();
    const audit = await new AxeBuilder({ page })
      .include(".desk-side")
      .withTags(["wcag2a", "wcag21a"])
      .analyze();
    expect(audit.violations.map((v) => v.id)).toEqual([]);
    await nav.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("slider", { name: /Send delay/ }).press("End");
    await button("Close inspector").click();
    const input = page.locator(".composer textarea").first();
    await input.fill("Review this change");
    const frame = page.locator("#chat-pane .composer");
    await expect(input).toBeFocused();
    await expect(input).toHaveCSS("outline-style", "none");
    await expect(frame).toHaveCSS("outline-style", "none");
    await expect(frame).toHaveCSS("box-shadow", /0px 0px 0px 3px/);
    await input.press("Tab");
    await expect(frame.locator("button:focus-visible")).toHaveCSS("outline-style", "solid");
    await expect(frame).not.toHaveCSS("box-shadow", /0px 0px 0px 3px/);
    await input.focus();
    await input.press("Enter");
    await button("Undo send").click();
    await expect(input).toHaveValue("Review this change");
    expect(sends).toBe(0);
  });
}

for (const width of [1000, 390]) {
  test(`roundtable keeps CLI choices and stable controls at ${width}px`, async ({ page }) => {
    const calls: string[] = [];
    await page.route("**/api/**", (route) => {
      if (route.request().url().endsWith("/discussion")) {
        calls.push(route.request().postDataJSON().providerId);
        return route.fulfill({ json: { text: "A long answer. ".repeat(120), usd: 0.01 } });
      }
      return route.fulfill({ json: [] });
    });
    await page.setViewportSize({ width, height: 800 });
    await openScreen(page, "chat-workspace", "ember");
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await page.getByRole("button", { name: /^Context usage/ }).click();
    const estimate = page.locator(".context-estimate");
    await expect(estimate).toContainText("187,728");
    expect(await estimate.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeLessThan(
      await page
        .locator(".context-meter-pop-head")
        .evaluate((el) => parseFloat(getComputedStyle(el).fontSize)),
    );
    await button("Close context breakdown").click();
    await button("Roundtable").click();
    const dialog = page.getByRole("dialog", { name: "Roundtable" });
    await expect(dialog).toContainText("Kiro CLI · claude-opus-5.5");
    await expect(dialog).not.toContainText("No provider");
    const question = dialog.getByLabel("Roundtable question");
    await question.fill("Suggest a test");
    const box = await dialog.boundingBox(),
      anchor = await question.boundingBox(),
      bottom = await dialog.getByText("Close", { exact: true }).boundingBox();
    expect(box!.x + box!.width).toBeLessThanOrEqual(width);
    for (const name of ["Solo", "Race", "Review", "Debate", "Team", "Consensus", "Add agent"]) {
      await dialog.getByRole("button", { name, exact: true }).click();
      expect(await dialog.boundingBox()).toEqual(box);
      expect(await question.boundingBox()).toEqual(anchor);
    }
    await expect(dialog).toContainText("Codex CLI");
    await expect(dialog).toContainText("Claude Code");
    await button("Start discussion").click();
    await expect(dialog.getByText(/Estimated spend/)).toBeVisible();
    await expect(button("Answers (4)")).toBeVisible();
    expect(calls).toHaveLength(4);
    expect(new Set(calls)).toEqual(new Set(["kiro-cli", "claude-code", "codex-cli"]));
    expect(calls[3]).toBe("kiro-cli");
    expect(await dialog.boundingBox()).toEqual(box);
    expect(await dialog.getByText("Close", { exact: true }).boundingBox()).toEqual(bottom);
    expect(
      await dialog.locator(".chat-studio-body").evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
  });
}

test("Compose and Conversations keep header and footer anchored while switching views", async ({
  page,
}) => {
  await page.route("**/api/**", (route) => route.fulfill({ json: [] }));
  await openScreen(page, "chat-workspace", "ember");
  for (const [opener, tabs] of [
    [page.getByRole("button", { name: "Expand", exact: true }), ["Markdown", "HTML", "Edit"]],
    [page.locator(".desk-title"), ["All chats", "Branches", "Organise", "Outline"]],
  ] as const) {
    await opener.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    const title = dialog.getByRole("heading").first();
    const top = await title.boundingBox();
    const actions = dialog.locator(".modal-actions");
    const bottom = await actions.boundingBox();
    for (const name of tabs) {
      await dialog.getByRole("button", { name, exact: true }).click();
      expect(await title.boundingBox()).toEqual(top);
      expect(await actions.boundingBox()).toEqual(bottom);
    }
    await page.keyboard.press("Escape");
    await expect(dialog).not.toBeVisible();
  }
});

test("chat inspector keeps its title and views in place when commands scroll", async ({ page }) => {
  await page.route("**/api/**", (route) => route.fulfill({ json: [] }));
  await page.setViewportSize({ width: 1000, height: 640 });
  await openScreen(page, "chat-workspace", "ember");
  await page.locator(".desk-head").getByRole("button", { name: "Commands", exact: true }).click();
  const rail = page.getByRole("navigation", { name: "Inspector views" });
  const close = page.getByRole("button", { name: "Close inspector" });
  const panel = page.locator(".desk-pane-content");
  const before = [await rail.boundingBox(), await close.boundingBox()];
  expect(
    await panel.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
      return el.scrollTop;
    }),
  ).toBeGreaterThan(0);
  expect([await rail.boundingBox(), await close.boundingBox()]).toEqual(before);
  await rail.getByRole("button", { name: "Settings" }).click();
  await expect(panel.getByRole("slider", { name: /Send delay/ })).toBeVisible();
  expect(await panel.evaluate((el) => el.scrollTop)).toBe(0);
});

test("history summary uses a separate model and supports cancellation and retry", async ({
  page,
}) => {
  const calls: { providerId: string; model: string }[] = [];
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/**", async (route) => {
    if (!route.request().url().endsWith("/discussion")) return route.fulfill({ json: [] });
    calls.push(route.request().postDataJSON());
    if (calls.length === 1) await pending;
    await route.fulfill({ json: { text: "Check refresh retries." } });
  });
  await openScreen(page, "chat-workspace", "ember");
  await page.locator(".desk-head").getByRole("button", { name: "Commands", exact: true }).click();
  await page
    .locator(".desk-side .chat-result")
    .filter({ hasText: /^Context$/ })
    .click();
  const dialog = page.getByRole("dialog", { name: "Chat context" });
  await dialog.getByRole("button", { name: /Provider: Kiro CLI/ }).click();
  await page.getByRole("menuitem", { name: "Codex CLI", exact: true }).click();
  await dialog.getByRole("button", { name: /Model:/ }).click();
  const other = page.getByRole("menuitem").last();
  const model = await other.getAttribute("data-value");
  await other.click();
  const start = dialog.getByRole("button", { name: "Summarise history" });
  await start.click();
  await expect(dialog.getByRole("progressbar", { name: "Generating summary" })).toBeVisible();
  await page.clock.setFixedTime(new Date("2026-03-01T08:00:04.000Z"));
  await expect(dialog.getByRole("timer")).toHaveText("4s");
  await dialog.getByRole("button", { name: "Cancel summary" }).click();
  await expect(start).toBeEnabled();
  release();
  await start.click();
  await expect(page.getByLabel("Draft for destination")).toHaveValue("Check refresh retries.");
  expect(calls).toHaveLength(2);
  for (const call of calls) expect(call).toMatchObject({ providerId: "codex-cli", model });
  await expect(page.locator(".composer .model-picker-combined-label")).toContainText("Kiro CLI");
});

for (const width of [320, 1100]) {
  test(`inspector views explain their purpose and fit at ${width}px`, async ({ page }) => {
    const path = "src/authentication/" + "long-directory-".repeat(6) + "/refresh.ts";
    await page.route("**/api/**", (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith("/workspace/git"))
        return route.fulfill({ json: { branch: "main", files: [{ path }] } });
      if (url.pathname.endsWith("/workspace/git/hunks"))
        return route.fulfill({
          json: { items: url.searchParams.get("path") === path ? [{ patch: "+new line" }] : [] },
        });
      return route.fulfill({ json: [] });
    });
    await page.setViewportSize({ width, height: 720 });
    await openScreen(page, "chat-workspace", "ember");
    await page.locator(".desk-head").getByRole("button", { name: "Commands" }).click();
    const inspector = page.getByLabel("Chat inspector");
    const content = inspector.locator(".desk-pane-content");
    const check = async (name: string) => {
      await expect(content).toHaveAttribute("data-view", name);
      await expect(content.locator(".desk-help")).toBeVisible();
      expect(
        await content.evaluate((el) => el.scrollWidth - el.clientWidth),
        name,
      ).toBeLessThanOrEqual(1);
    };
    await check("Commands");
    const rail = inspector.getByRole("navigation", { name: "Inspector views" });
    const go = async (name: string) => {
      const groups: Record<string, string> = {
        Inbox: "Chat",
        Outline: "Chat",
        Review: "Changes",
        Files: "Changes",
        Artefacts: "Changes",
        Trust: "Context",
        Memory: "Context",
        Plan: "Agents",
      };
      await rail.getByRole("button", { name: groups[name] ?? name, exact: true }).click();
      if (groups[name])
        await inspector
          .getByRole("navigation", { name: "Related views" })
          .getByRole("button", { name, exact: true })
          .click();
    };
    for (const name of [
      "Inbox",
      "Outline",
      "Context",
      "Trust",
      "Review",
      "Artefacts",
      "Agents",
      "Plan",
      "Memory",
      "Settings",
      "Files",
    ]) {
      await go(name);
      await check(name);
    }
    const file = inspector.locator(".desk-file");
    await expect(file.locator("strong")).toHaveText("refresh.ts");
    await expect(file.locator("small")).toHaveText(path.slice(0, path.lastIndexOf("/") + 1));
    if (width > 320) {
      await inspector.getByRole("button", { name: "Expand panel" }).click();
      await check("Files");
      await go("Outline");
      await expect(inspector.getByRole("button", { name: "Narrow" })).toBeVisible();
      await go("Files");
    }
    await file.getByRole("button", { name: "Diff", exact: true }).click();
    await expect(file.locator("pre")).toHaveText("+new line");
    await check("Files");
    await file.getByRole("button", { name: "Mention" }).click();
    await expect(inspector).toBeHidden();
    await expect(page.locator(".composer textarea").first()).toHaveValue("@" + path);
  });
}

test("session header shares chat tools and keeps a standalone title in focus mode", async ({
  page,
}) => {
  await page.route("**/api/**", (route) => route.fulfill({ json: [] }));
  await page.setViewportSize({ width: 1122, height: 760 });
  await openScreen(page, "chat-header", "ember");
  const tools = page.getByRole("group", { name: "Chat tools" });
  const title = page.getByLabel("Session title");
  const top = page.locator(".topbar");
  const inspector = page.getByLabel("Chat inspector");
  await expect(top.locator(".desk-head")).toBeVisible();
  await expect(top.getByRole("button", { name: "Replay", exact: true })).toBeVisible();
  await expect(title).toHaveValue(/Investigate the session/);
  await expect(top.locator(".topbar-meta")).toContainText("claude-opus-5.5");
  await expect(tools).toContainText("fix/session-refresh");
  await expect(tools).not.toContainText(/Investigate the session|claude-opus/);
  await expect(page.locator(".desk-host")).toHaveCSS("height", "0px");
  await tools.getByRole("button", { name: "Inspector" }).click();
  await expect(inspector).toBeVisible();
  expect((await inspector.boundingBox())!.y).toBe((await top.boundingBox())!.height);
  await page.setViewportSize({ width: 390, height: 760 });
  await expect(page.locator("#chat-pane .desk-head")).toBeVisible();
  await expect(tools).not.toContainText(/Investigate the session|claude-opus/);
  expect(await tools.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await page.getByRole("button", { name: "Close inspector" }).click();
  await page.setViewportSize({ width: 1122, height: 760 });
  await expect(top.locator(".desk-head")).toBeVisible();
  const focus = tools.getByRole("button", { name: "Toggle focus mode" });
  await tools.getByRole("button", { name: "Commands", exact: true }).click();
  await inspector.getByRole("button", { name: "Focus mode", exact: true }).click();
  await expect(tools).toContainText("Investigate the session");
  await expect(tools).toContainText("claude-opus-5.5");
  await focus.click();
  await expect(top.locator(".desk-head")).toBeVisible();
  await tools.locator(".desk-title").click();
  await expect(page.getByRole("dialog")).toBeVisible();
});

test("chat protects Compose edits and restores focus after closing tools", async ({ page }) => {
  await page.route("**/api/**", (route) => route.fulfill({ json: [] }));
  await openScreen(page, "chat-workspace", "ember");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("Expand").click();
  const editor = page.getByLabel("Expanded draft");
  await expect(editor).toBeFocused();
  await editor.fill("Review the refresh logic");
  await editor.press("Control+f");
  await expect(page.getByLabel("Find in chat")).toHaveCount(0);
  await editor.press("Escape");
  await expect(button("Keep editing")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue("Review the refresh logic");
  await button("Use draft").click();
  await expect(page.locator(".composer textarea").first()).toHaveValue("Review the refresh logic");
  await button("Expand").click();
  await editor.fill("Discard this change");
  await button("Cancel").click();
  await button("Discard changes").click();
  await expect(page.locator(".composer textarea").first()).toHaveValue("Review the refresh logic");
  const inbox = button("Conversation inbox");
  await inbox.click();
  await expect(button("Chat")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(inbox).toBeFocused();
  await page.locator(".desk-title").click();
  await button("Failure").click();
  await expect(page.getByText("No matching entries in this chat.")).toBeVisible();
  await button("All chats").click();
  await page.getByLabel("Search all chats").fill("missing conversation");
  await expect(page.getByText(/No chats found/)).toBeVisible();
  await button("Clear filters").click();
  await expect(page.locator(".chat-result").first()).toBeVisible();
});

test("chat queue keeps turn controls reachable in short and narrow windows", async ({ page }) => {
  await page.route("**/api/**", (route) => route.fulfill({ json: [] }));
  await openScreen(page, "chat-queue", "ember");
  for (const [width, height] of [
    [768, 440],
    [320, 730],
  ]) {
    await page.setViewportSize({ width, height });
    await expect(page.locator(".prompt-queue-item")).toHaveCount(2);
    for (const name of [/^Steer now/, /^Stop$/, /^Queue$/]) {
      await expect(page.getByRole("button", { name })).toBeInViewport({ ratio: 1 });
    }
    await page.getByRole("button", { name: "Edit queued prompt" }).last().focus();
    await expect(page.locator(".composer-send")).toBeInViewport({ ratio: 1 });
    expect(
      await page.locator(".composer-extras").evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1);
  }
});

test("handover warning follows the composer column at wide and narrow widths", async ({ page }) => {
  await page.route("**/api/**", (route) => route.fulfill({ json: [] }));
  await openScreen(page, "chat-header", "ember");
  const warning = page.getByRole("button", { name: /Context nearly full/ });
  const composer = page.locator("#chat-pane .composer");
  for (const width of [1240, 740, 320]) {
    await page.setViewportSize({ width, height: 760 });
    await expect(warning).toBeVisible();
    const frame = (await composer.boundingBox())!;
    const notice = (await warning.boundingBox())!;
    expect(Math.abs(notice.x - frame.x)).toBeLessThanOrEqual(1);
    expect(notice.x + notice.width).toBeLessThanOrEqual(frame.x + frame.width + 1);
    expect(notice.y + notice.height).toBeLessThanOrEqual(
      (await page.locator(".desk-composer-actions").boundingBox())!.y,
    );
  }
  await warning.click();
  await expect(page.getByRole("dialog", { name: "Handover" })).toBeVisible();
});

test("selection and side questions preserve the main draft", async ({ page }) => {
  await page.route("**/api/**", (route) => route.fulfill({ json: [] }));
  await openScreen(page, "chat-workspace", "ember");
  const input = page.locator(".composer textarea").first();
  await input.fill("Keep this draft");
  await page
    .locator(".msg.assistant .md-bubble")
    .first()
    .evaluate((node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
    });
  await page.getByRole("button", { name: "Ask separately" }).click();
  await expect(page.getByLabel("Roundtable question")).toHaveValue(/retry test/);
  await expect(input).toHaveValue("Keep this draft");
  await expect(page.getByRole("button", { name: "Solo", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});

test("reply exploration prepares a two-specialist review without sending", async ({ page }) => {
  let calls = 0;
  await page.route("**/api/**", (route) => {
    if (route.request().url().endsWith("/discussion")) calls++;
    return route.fulfill({ json: [] });
  });
  await openScreen(page, "chat-workspace", "ember");
  await page.getByText("Explore reply").first().click();
  await page.locator(".reply-actions").getByRole("button", { name: "Review", exact: true }).click();
  await expect(page.getByLabel("Roundtable question")).toHaveValue(/retry test/);
  await expect(page.getByLabel("Assignment 1")).toHaveValue("Security");
  await expect(page.getByLabel("Assignment 2")).toHaveValue("Performance");
  expect(calls).toBe(0);
});

test("answer style previews what will be appended to the next prompt", async ({ page }) => {
  await page.route("**/api/**", (route) => route.fulfill({ json: [] }));
  await openScreen(page, "chat-workspace", "paper");
  await page.getByText("Answer style", { exact: true }).click();
  await page.getByLabel("Next answer").selectOption("Concise");
  await page.getByText("Preview attached context").click();
  await expect(page.getByText("Answer style: Concise.", { exact: true })).toBeVisible();
});

test("reply exploration keeps a synthesis beside the unsent draft", async ({ page }) => {
  let calls = 0;
  await page.route("**/api/**", (route) => {
    if (route.request().url().endsWith("/discussion"))
      return route.fulfill({ json: { text: "Report " + ++calls, usd: 0, estimated: true } });
    return route.fulfill({ json: [] });
  });
  await openScreen(page, "chat-workspace", "ember");
  const input = page.locator(".composer textarea").first();
  await input.fill("Original draft");
  await page.getByText("Explore reply").first().click();
  await page.locator(".reply-actions").getByRole("button", { name: "Review", exact: true }).click();
  await page.getByRole("button", { name: "Start discussion" }).click();
  await page.getByRole("button", { name: "Keep beside draft" }).click();
  await expect(input).toHaveValue("Original draft");
  expect(calls).toBe(3);
  await page.locator(".discussion-report > summary").click();
  await page.getByRole("button", { name: "Draft fixes", exact: true }).click();
  await expect(input).toHaveValue(/Original draft[\s\S]*Report 3/);
});

test("answer style and symbol mentions stay editable", async ({ page }) => {
  await page.route("**/api/**", (route) =>
    route.fulfill({
      json: route.request().url().endsWith("/workspace/symbols")
        ? {
            items: [
              { kind: "symbol", symbol: "refreshToken", path: "src/auth.ts", line: 13, score: 1 },
            ],
          }
        : [],
    }),
  );
  await openScreen(page, "chat-workspace", "ember");
  const input = page.locator(".composer textarea").first();
  await input.fill("Check @symbol:refresh");
  await page.getByRole("option", { name: /refreshToken/ }).click();
  await expect(input).toHaveValue("Check @src/auth.ts (refreshToken at line 13) ");
});

test("review evidence is opt-in and saved reviews survive a reload", async ({ page }) => {
  const prompts: string[] = [];
  await page.route("**/api/**", (route) => {
    if (route.request().url().endsWith("/discussion")) {
      prompts.push(route.request().postDataJSON().prompt);
      return route.fulfill({ json: { text: "Review response", usd: 0, estimated: true } });
    }
    return route.fulfill({ json: [] });
  });
  await openScreen(page, "chat-workspace", "ember");
  await page.getByText("Explore reply").first().click();
  await page.getByRole("button", { name: "Ask another model" }).click();
  await page.getByText(/Include evidence/).click();
  await page
    .getByText(/Original request and guidance/)
    .first()
    .click();
  const request = page.getByLabel("Share Original request and guidance");
  await expect(request).not.toBeChecked();
  await request.check();
  expect(prompts).toHaveLength(0);
  await page.getByRole("button", { name: "Start discussion" }).click();
  await page.getByRole("button", { name: /Keep beside draft/ }).click();
  expect(prompts[0]).toContain("Original request and guidance");
  expect(prompts[0]).not.toContain("Conversation through this reply");
  await page.reload();
  await page.locator(".discussion-report > summary").click();
  await page.getByLabel("Resolved by me").check();
  await page.reload();
  await page.locator(".discussion-report > summary").click();
  await expect(page.getByLabel("Resolved by me")).toBeChecked();
  await page.getByRole("button", { name: "Dismiss report" }).click();
  await page.reload();
  await expect(page.locator(".composer textarea").first()).toBeVisible();
  await expect(page.locator(".discussion-report")).toHaveCount(0);
});
