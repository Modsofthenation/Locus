import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { promisify } from "node:util";
import {
  SAMPLE_RACE_SIZE,
  SAMPLE_RACE_TITLE,
  SAMPLE_TASK_PROMPT,
  SAMPLE_TASK_TITLE,
  hasUsableKey,
  isSampleSession,
  type AgentSession,
  type CreateSessionInput,
  type LocusConfig,
  type SampleTaskInput,
  type SampleTaskResult,
  type WorktreeAgentSpec,
} from "@locus/shared";

const execFileAsync = promisify(execFile);

/**
 * Bundled sample project: a café receipt page whose total skips the last line. The cart logic
 * sits in `index.html`'s `<script id="cart">` so the page previews with no server and no
 * install; `cart.test.js` runs that block under `node --test`. The page checks its own total
 * against the lines, so the fix shows on screen as well as in the tests.
 */
export const SAMPLE_REPO_FILES: Record<string, string> = {
  "package.json": `${JSON.stringify(
    {
      name: "locus-sample",
      version: "1.0.0",
      private: true,
      type: "module",
      scripts: { test: "node --test" },
    },
    null,
    2,
  )}\n`,
  "index.html": [
    "<!doctype html>",
    '<html lang="en">',
    "  <head>",
    '    <meta charset="utf-8" />',
    '    <meta name="viewport" content="width=device-width, initial-scale=1" />',
    "    <title>Corner Café · receipt</title>",
    "    <style>",
    "      body {",
    "        margin: 0;",
    "        min-height: 100vh;",
    "        display: grid;",
    "        place-items: center;",
    "        background: #f3efe7;",
    '        font: 15px/1.4 "Courier New", ui-monospace, monospace;',
    "        color: #2b2620;",
    "      }",
    "      .receipt {",
    "        width: min(320px, 90vw);",
    "        padding: 24px 22px 18px;",
    "        background: #fffdf8;",
    "        box-shadow: 0 12px 30px rgb(0 0 0 / 0.12);",
    "      }",
    "      h1 { margin: 0; font-size: 20px; text-align: center; letter-spacing: 0.08em; }",
    "      .sub { margin: 2px 0 14px; text-align: center; color: #8a8072; }",
    "      ul { list-style: none; margin: 0; padding: 10px 0; border-block: 1px dashed #c9bfae; }",
    "      li, .total { display: flex; justify-content: space-between; gap: 12px; }",
    "      li + li { margin-top: 6px; }",
    "      .total { margin: 12px 0 0; font-size: 18px; font-weight: 700; }",
    "      .check { margin: 14px 0 0; padding: 8px 10px; border-radius: 6px; text-align: center; font-weight: 700; }",
    "      .check.ok { background: #dcf3e2; color: #17652f; }",
    "      .check.bad { background: #fbe0dc; color: #9b2418; }",
    "    </style>",
    "  </head>",
    "  <body>",
    '    <main class="receipt">',
    "      <h1>CORNER CAFÉ</h1>",
    '      <p class="sub">Order #1042</p>',
    '      <ul id="lines"></ul>',
    '      <p class="total"><span>TOTAL</span><strong id="total"></strong></p>',
    '      <p id="check" class="check"></p>',
    "    </main>",
    '    <script id="cart">',
    "      /** One line of the receipt: price × quantity. */",
    "      function lineTotal(item) {",
    "        return item.price * item.qty;",
    "      }",
    "",
    "      /** The receipt total: every line added up. */",
    "      function cartTotal(items) {",
    "        let total = 0;",
    "        for (let i = 0; i < items.length - 1; i++) {",
    "          total += lineTotal(items[i]);",
    "        }",
    "        return Math.round(total * 100) / 100;",
    "      }",
    "    </script>",
    "    <script>",
    "      const ORDER = [",
    '        { name: "Flat white", price: 4.5, qty: 2 },',
    '        { name: "Banana bread", price: 5.25, qty: 1 },',
    '        { name: "Orange juice", price: 6, qty: 1 },',
    '        { name: "Almond croissant", price: 4.75, qty: 2 },',
    "      ];",
    "      const money = (n) => `$${n.toFixed(2)}`;",
    '      document.getElementById("lines").innerHTML = ORDER.map(',
    "        (item) => `<li><span>${item.qty} × ${item.name}</span><span>${money(lineTotal(item))}</span></li>`,",
    '      ).join("");',
    "      const total = cartTotal(ORDER);",
    '      document.getElementById("total").textContent = money(total);',
    "      // Check the total against the lines on screen, independently of cartTotal.",
    "      const expected = ORDER.reduce((sum, item) => sum + item.price * item.qty, 0);",
    "      const off = Math.round((expected - total) * 100) / 100;",
    '      const check = document.getElementById("check");',
    '      check.className = off === 0 ? "check ok" : "check bad";',
    "      check.textContent =",
    "        off === 0",
    '          ? "✓ Total matches the lines"',
    '          : `✕ Total is ${money(Math.abs(off))} ${off > 0 ? "short" : "over"}`;',
    "    </script>",
    "  </body>",
    "</html>",
    "",
  ].join("\n"),
  "cart.test.js": [
    'import test from "node:test";',
    'import assert from "node:assert/strict";',
    'import { readFileSync } from "node:fs";',
    'import vm from "node:vm";',
    "",
    '// The cart logic lives in index.html (<script id="cart">) so the page runs without a server.',
    'const html = readFileSync(new URL("./index.html", import.meta.url), "utf8");',
    'const source = html.match(/<script id="cart">([\\s\\S]*?)<\\/script>/)?.[1];',
    "assert.ok(source, 'index.html needs its <script id=\"cart\"> block');",
    "const cart = vm.createContext({});",
    "vm.runInContext(source, cart);",
    "",
    'test("the total adds every line", () => {',
    "  const order = [",
    "    { price: 4.5, qty: 2 },",
    "    { price: 6, qty: 1 },",
    "  ];",
    "  assert.equal(cart.cartTotal(order), 15);",
    "});",
    "",
    'test("a single item is its own total", () => {',
    "  assert.equal(cart.cartTotal([{ price: 3, qty: 3 }]), 9);",
    "});",
    "",
    'test("an empty order totals 0", () => {',
    "  assert.equal(cart.cartTotal([]), 0);",
    "});",
    "",
  ].join("\n"),
  "README.md": [
    "# Corner Café receipt",
    "",
    "A tiny page with one bug: the receipt total is wrong. Open `index.html` to see it, and run",
    "`npm test` (or `node --test`) to see the failing test. The cart logic is the",
    '`<script id="cart">` block in `index.html`.',
    "",
  ].join("\n"),
};

export const SAMPLE_BRANCH = "main";

function within(path: string, root: string): boolean {
  const full = resolve(path);
  const base = resolve(root);
  return full === base || full.startsWith(base + sep);
}

/**
 * A sample chat or sample-race attempt working in a worktree of the bundled sample repo (the
 * parent branches from `samples/receipt`, its racers from the parent's worktree). Title alone
 * is not enough: renaming a chat must not change what it may run without asking.
 */
export function isSampleCheckoutSession(
  session: Pick<AgentSession, "title" | "worktree">,
  dataDir: string,
): boolean {
  const worktree = session.worktree;
  if (!isSampleSession(session) || !worktree) return false;
  const worktrees = join(dataDir, "worktrees");
  if (!within(worktree.path, worktrees)) return false;
  const repo = sampleRepoDir(dataDir);
  if (within(worktree.source, repo)) return true;
  // A racer: its source is the race parent's worktree, itself named after the sample repo.
  return (
    within(worktree.source, worktrees) &&
    /^receipt-/.test(worktree.source.split(/[\\/]/).pop() ?? "")
  );
}

export function sampleRepoDir(dataDir: string): string {
  return join(dataDir, "samples", "receipt");
}

const GIT_IDENTITY = [
  "-c",
  "user.name=Locus",
  "-c",
  "user.email=locus@localhost",
  "-c",
  "commit.gpgsign=false",
  "-c",
  "core.hooksPath=",
];

async function git(cwd: string, args: string[]): Promise<string> {
  try {
    const { stdout } = await execFileAsync("git", [...GIT_IDENTITY, ...args], {
      cwd,
      timeout: 20_000,
      maxBuffer: 2_000_000,
      windowsHide: true,
    });
    return stdout.trim();
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") throw new Error("Git is not installed");
    const stderr = (err as { stderr?: string }).stderr?.trim();
    throw new Error(stderr || (err instanceof Error ? err.message : "git failed"));
  }
}

async function writeSampleFiles(dir: string): Promise<void> {
  for (const [rel, text] of Object.entries(SAMPLE_REPO_FILES)) {
    const target = join(dir, rel);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, text);
  }
}

async function createSampleRepo(dir: string): Promise<string> {
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  await git(dir, ["init", "-q"]);
  await git(dir, ["symbolic-ref", "HEAD", `refs/heads/${SAMPLE_BRANCH}`]);
  await writeSampleFiles(dir);
  await git(dir, ["add", "-A"]);
  await git(dir, ["commit", "-q", "-m", "Initial commit"]);
  return git(dir, ["rev-parse", "HEAD"]);
}

/**
 * Create the sample repo under the Locus home, or reuse it and reset `main` to the
 * initial commit so every run starts from the same failing test.
 */
export async function ensureSampleRepo(dataDir: string): Promise<{ dir: string; base: string }> {
  const dir = sampleRepoDir(dataDir);
  if (existsSync(join(dir, ".git"))) {
    try {
      const roots = (await git(dir, ["rev-list", "--max-parents=0", "HEAD"])).split("\n");
      const base = roots[roots.length - 1]?.trim();
      if (base) {
        await git(dir, ["checkout", "-q", "-f", "-B", SAMPLE_BRANCH, base]);
        await git(dir, ["clean", "-q", "-fdx"]);
        return { dir, base };
      }
    } catch (err) {
      if (err instanceof Error && err.message === "Git is not installed") throw err;
      /* broken sample repo: rebuild below */
    }
  }
  return { dir, base: await createSampleRepo(dir) };
}

function readyProviders(config: LocusConfig) {
  return config.providers.filter(
    (row) => row.enabled && hasUsableKey(row.apiKey, row.baseUrl, row.kind),
  );
}

export function pickSampleProvider(
  config: LocusConfig,
  input: SampleTaskInput,
): { providerId: string; model: string } {
  const ready = readyProviders(config);
  const provider = ready.find((row) => row.id === input.providerId) ?? ready[0];
  if (!provider) throw new Error("Add a provider first");
  const model =
    (provider.id === input.providerId ? input.model?.trim() : "") ||
    provider.defaultModel ||
    provider.models?.[0] ||
    "";
  return { providerId: provider.id, model };
}

/**
 * Who races the sample: the picked provider and model first, then other ready providers'
 * default models, then the picked provider's other models. When there are fewer than `size`
 * distinct choices the picked model runs again, so a race is still a race of attempts.
 * Cursor Cloud skips the local guest, so it cannot hold a worktree and never races.
 */
export function pickSampleRacers(
  config: LocusConfig,
  input: SampleTaskInput,
  size = SAMPLE_RACE_SIZE,
): WorktreeAgentSpec[] {
  const first = pickSampleProvider(config, input);
  const out: WorktreeAgentSpec[] = [first];
  const seen = new Set([`${first.providerId}\n${first.model}`]);
  const add = (providerId: string, model: string) => {
    const key = `${providerId}\n${model}`;
    if (out.length >= size || !model || seen.has(key)) return;
    seen.add(key);
    out.push({ providerId, model });
  };
  const ready = readyProviders(config).filter((row) => row.kind !== "cursor");
  for (const row of ready) {
    if (row.id !== first.providerId) add(row.id, row.defaultModel || row.models?.[0] || "");
  }
  const picked = ready.find((row) => row.id === first.providerId);
  for (const model of [picked?.defaultModel ?? "", ...(picked?.models ?? [])]) {
    add(first.providerId, model);
  }
  while (out.length < size) out.push({ ...first });
  return out;
}

export interface SampleTaskDeps {
  dataDir: string;
  loadConfig: () => Promise<LocusConfig>;
  /** SessionService.create with a trusted worktree source. */
  create: (input: CreateSessionInput, worktreeSource: string) => Promise<AgentSession>;
  /** SessionService.spawnWorkers: one worktree agent per spec, all sent `prompt`. Races need it. */
  spawnWorkers?: (
    parentId: string,
    body: { agents: WorktreeAgentSpec[]; prompt: string },
  ) => Promise<AgentSession[]>;
  /** SessionService.sendChat: a race that cannot fan out runs the prompt on its parent. */
  sendChat?: (id: string, prompt: string) => Promise<unknown>;
  /** Re-read a session after its racers were linked to it. */
  getSession?: (id: string) => Promise<AgentSession | undefined>;
}

/**
 * Reset the bundled sample repo, start a Host agent in a new git worktree of it, and send
 * the fix-the-receipt prompt. Host needs no Docker or QEMU.
 *
 * With `race`, the Host agent is a parent with no prompt of its own: SAMPLE_RACE_SIZE racers
 * branch their own worktrees from it and take the prompt in parallel, and the winner merges
 * back into the parent's worktree from Compare. If the racers cannot start, the parent runs
 * the prompt alone so the first run still does something.
 */
export async function startSampleTask(
  deps: SampleTaskDeps,
  input: SampleTaskInput = {},
): Promise<SampleTaskResult> {
  const config = await deps.loadConfig();
  const { providerId, model } = pickSampleProvider(config, input);
  const race = Boolean(input.race && deps.spawnWorkers);
  const racers = race ? pickSampleRacers(config, input) : [];
  const sample = await ensureSampleRepo(deps.dataDir);
  const session = await deps.create(
    {
      title: race ? SAMPLE_RACE_TITLE : SAMPLE_TASK_TITLE,
      os: "ubuntu",
      templateId: config.templates.find((row) => row.os === "ubuntu")?.id ?? "host",
      runtime: "host",
      providerId,
      model,
      startVm: false,
      worktree: true,
      ...(race ? {} : { prompt: SAMPLE_TASK_PROMPT }),
      ...(input.surface ? { surface: input.surface } : {}),
    },
    sample.dir,
  );
  if (!race) return { session };
  try {
    const workers = await deps.spawnWorkers!(session.id, {
      agents: racers,
      prompt: SAMPLE_TASK_PROMPT,
    });
    return { session: (await deps.getSession?.(session.id)) ?? session, workers };
  } catch (err) {
    const raceError = err instanceof Error ? err.message : String(err);
    await deps.sendChat?.(session.id, SAMPLE_TASK_PROMPT);
    return { session: (await deps.getSession?.(session.id)) ?? session, raceError };
  }
}
