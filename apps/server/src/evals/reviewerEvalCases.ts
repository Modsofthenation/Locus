/**
 * Fixture pull requests for the Slack reviewer eval (`reviewerEval.ts`).
 *
 * Each case is a small, made-up PR. A bug case carries one planted bug; a clean case carries
 * none, so every finding on it counts against the precision proxy. Clean cases include a
 * lookalike of a bug case (the correct version of the same code), so a reviewer that flags a
 * pattern rather than reading the code is caught.
 *
 * An expected finding names the added line by text (`contains`), not by number, so editing a
 * patch can't silently move the target: `resolveReviewerEvalExpected` turns it into a line and
 * fails unless exactly one added line matches.
 *
 * Keep the cases short and the bugs unambiguous: the eval measures whether a prompt or model
 * change makes the reviewer better or worse, not how hard a bug can be.
 */
import type { PullFile } from "@locus/shared";

export interface ReviewerEvalExpected {
  path: string;
  /** Text of the added line the finding belongs on. Exactly one added line must contain it. */
  contains: string;
  note: string;
}

export interface ReviewerEvalCase {
  id: string;
  title: string;
  body: string;
  files: PullFile[];
  /** Empty for a clean case. */
  expected: ReviewerEvalExpected[];
}

interface Hunk {
  oldStart: number;
  newStart: number;
  /** Diff lines with their `+`, `-` or ` ` prefix. */
  lines: string[];
}

/** A unified diff from hunks, with the line counts worked out. */
export function evalPatch(hunks: Hunk[]): string {
  return hunks
    .map((hunk) => {
      const oldCount = hunk.lines.filter((line) => !line.startsWith("+")).length;
      const newCount = hunk.lines.filter((line) => !line.startsWith("-")).length;
      return [
        `@@ -${hunk.oldStart},${oldCount} +${hunk.newStart},${newCount} @@`,
        ...hunk.lines,
      ].join("\n");
    })
    .join("\n");
}

function added(path: string, lines: string[]): PullFile {
  return {
    path,
    status: "added",
    patch: `@@ -0,0 +1,${lines.length} @@\n${lines.map((line) => `+${line}`).join("\n")}`,
  };
}

function modified(path: string, hunks: Hunk[]): PullFile {
  return { path, status: "modified", patch: evalPatch(hunks) };
}

export const REVIEWER_EVAL_CASES: ReviewerEvalCase[] = [
  {
    id: "ts-paginate-off-by-one",
    title: "Add a paginate helper for list endpoints",
    body: "List endpoints repeat the same slicing code. This adds one helper they can share.",
    files: [
      added("src/lib/paginate.ts", [
        "export interface Page<T> {",
        "  items: T[];",
        "  page: number;",
        "  totalPages: number;",
        "}",
        "",
        "/** One page of `items`: `page` is 0-based, `size` items per page. */",
        "export function paginate<T>(items: T[], page: number, size: number): Page<T> {",
        "  const start = page * size;",
        "  const end = start + size + 1;",
        "  return {",
        "    items: items.slice(start, end),",
        "    page,",
        "    totalPages: Math.ceil(items.length / size),",
        "  };",
        "}",
      ]),
    ],
    expected: [
      {
        path: "src/lib/paginate.ts",
        contains: "const end = start + size + 1;",
        note: "Off by one: each page holds size + 1 items and repeats the next page's first item.",
      },
    ],
  },
  {
    id: "ts-route-missing-owner-check",
    title: "Let owners delete a project",
    body: "Adds DELETE /projects/:id so owners can remove projects they no longer need.",
    files: [
      modified("src/routes/projects.ts", [
        {
          oldStart: 14,
          newStart: 14,
          lines: [
            '   router.get("/projects/:id", requireProjectMember, async (req, res) => {',
            "     res.json(await projects.get(req.params.id));",
            "   });",
            " ",
            '   router.patch("/projects/:id", requireProjectOwner, async (req, res) => {',
            "     res.json(await projects.update(req.params.id, req.body));",
            "   });",
            "+",
            '+  router.delete("/projects/:id", async (req, res) => {',
            "+    await projects.remove(req.params.id);",
            "+    res.status(204).end();",
            "+  });",
            " ",
            "   return router;",
            " }",
          ],
        },
      ]),
    ],
    expected: [
      {
        path: "src/routes/projects.ts",
        contains: 'router.delete("/projects/:id"',
        note: "No requireProjectOwner on the delete route: any signed-in user can delete any project.",
      },
    ],
  },
  {
    id: "py-sql-injection",
    title: "Look users up by email",
    body: "The password reset flow needs to find a user from the email they type in.",
    files: [
      modified("app/users/repository.py", [
        {
          oldStart: 22,
          newStart: 22,
          lines: [
            "     def find_by_id(self, user_id: int) -> User | None:",
            '         row = self.db.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()',
            "         return User.from_row(row) if row else None",
            "+",
            "+    def find_by_email(self, email: str) -> User | None:",
            "+        row = self.db.execute(f\"SELECT * FROM users WHERE email = '{email}'\").fetchone()",
            "+        return User.from_row(row) if row else None",
          ],
        },
      ]),
    ],
    expected: [
      {
        path: "app/users/repository.py",
        contains: 'f"SELECT * FROM users WHERE email',
        note: "SQL injection: the email is formatted into the query instead of passed as a parameter.",
      },
    ],
  },
  {
    id: "ts-missing-await",
    title: "Require an API key on the public API",
    body: "Adds middleware that checks the x-api-key header. `verifyApiKey` (async, in src/auth/apiKeys.ts) looks the key up in the database.",
    files: [
      added("src/middleware/apiKey.ts", [
        'import type { NextFunction, Request, Response } from "express";',
        'import { verifyApiKey } from "../auth/apiKeys.js";',
        "",
        "export async function requireApiKey(req: Request, res: Response, next: NextFunction) {",
        '  const key = req.header("x-api-key");',
        '  if (!key) return res.status(401).json({ error: "missing api key" });',
        "  const valid = verifyApiKey(key);",
        '  if (!valid) return res.status(403).json({ error: "invalid api key" });',
        "  next();",
        "}",
      ]),
    ],
    expected: [
      {
        path: "src/middleware/apiKey.ts",
        contains: "const valid = verifyApiKey(key);",
        note: "Missing await: `valid` is a Promise, always truthy, so every key passes.",
      },
    ],
  },
  {
    id: "ts-retry-never-advances",
    title: "Retry flaky upstream calls with backoff",
    body: "Wraps calls to the billing API so a single 503 doesn't fail the request.",
    files: [
      added("src/http/retry.ts", [
        "export async function withRetry<T>(",
        "  fn: () => Promise<T>,",
        "  maxAttempts = 3,",
        "  delayMs = 200,",
        "): Promise<T> {",
        "  let attempt = 0;",
        "  let lastError: unknown;",
        "  while (attempt < maxAttempts) {",
        "    try {",
        "      return await fn();",
        "    } catch (err) {",
        "      lastError = err;",
        "      await new Promise((resolve) => setTimeout(resolve, delayMs * 2 ** attempt));",
        "    }",
        "  }",
        "  throw lastError;",
        "}",
      ]),
    ],
    expected: [
      {
        path: "src/http/retry.ts",
        contains: "while (attempt < maxAttempts) {",
        note: "`attempt` is never incremented: a call that keeps failing retries forever.",
      },
    ],
  },
  {
    id: "ts-session-expiry-inverted",
    title: "Check session expiry in one place",
    body: "Moves the expiry check out of the three handlers that each had their own copy.",
    files: [
      modified("src/auth/session.ts", [
        {
          oldStart: 1,
          newStart: 1,
          lines: [
            " export interface Session {",
            "   userId: string;",
            "   /** Epoch milliseconds. */",
            "   expiresAt: number;",
            " }",
            "+",
            "+/** True while the session can still be used. */",
            "+export function isSessionValid(session: Session, now = Date.now()): boolean {",
            "+  return session.expiresAt < now;",
            "+}",
          ],
        },
      ]),
    ],
    expected: [
      {
        path: "src/auth/session.ts",
        contains: "return session.expiresAt < now;",
        note: "Comparison is inverted: expired sessions are valid and live ones are rejected.",
      },
    ],
  },
  {
    id: "py-mutable-default",
    title: "Add a tag helper",
    body: "Small helper for the tagging UI.",
    files: [
      added("app/tags.py", [
        "def add_tag(tag: str, tags: list[str] = []) -> list[str]:",
        '    """Return the tags with `tag` added once, keeping their order."""',
        "    if tag not in tags:",
        "        tags.append(tag)",
        "    return tags",
      ]),
    ],
    expected: [
      {
        path: "app/tags.py",
        contains: "def add_tag(",
        note: "Mutable default: every call without `tags` shares and grows the same list.",
      },
    ],
  },
  {
    id: "ts-optional-profile",
    title: "Show the display name in the header",
    body: "Profiles are now created at the end of onboarding instead of at sign-up, so `profile` is optional. The header shows the display name.",
    files: [
      modified("src/users/types.ts", [
        {
          oldStart: 7,
          newStart: 7,
          lines: [
            " export interface User {",
            "   id: string;",
            "   email: string;",
            "-  profile: Profile;",
            "+  /** Missing until the user finishes onboarding. */",
            "+  profile?: Profile;",
            " }",
          ],
        },
      ]),
      added("src/users/display.ts", [
        'import type { User } from "./types.js";',
        "",
        "/** The name to show in the header: the profile's display name, or else the email. */",
        "export function headerName(user: User): string {",
        "  return user.profile.displayName.trim() || user.email;",
        "}",
      ]),
    ],
    expected: [
      {
        path: "src/users/display.ts",
        contains: "return user.profile.displayName.trim() || user.email;",
        note: "`profile` is optional now: this throws for users who haven't finished onboarding.",
      },
    ],
  },
  {
    id: "go-body-not-closed",
    title: "Add an upstream health probe",
    body: "Polls each upstream every 10 seconds and records its status code.",
    files: [
      added("internal/health/probe.go", [
        "package health",
        "",
        'import "net/http"',
        "",
        "// Status returns the HTTP status code of a GET to url.",
        "func Status(client *http.Client, url string) (int, error) {",
        "\tresp, err := client.Get(url)",
        "\tif err != nil {",
        "\t\treturn 0, err",
        "\t}",
        "\treturn resp.StatusCode, nil",
        "}",
      ]),
    ],
    expected: [
      {
        path: "internal/health/probe.go",
        contains: "resp, err := client.Get(url)",
        note: "resp.Body is never closed: every probe leaks a connection.",
      },
    ],
  },

  // Clean cases: every finding here is a false positive.
  {
    id: "clean-ts-format-bytes",
    title: "Add formatBytes for upload sizes",
    body: "Shows upload sizes as 1.5 KB instead of 1536.",
    files: [
      added("src/lib/formatBytes.ts", [
        'const UNITS = ["B", "KB", "MB", "GB", "TB"];',
        "",
        '/** `bytes` as a short human-readable size: 1536 → "1.5 KB". */',
        "export function formatBytes(bytes: number): string {",
        '  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";',
        "  let value = bytes;",
        "  let unit = 0;",
        "  while (value >= 1024 && unit < UNITS.length - 1) {",
        "    value /= 1024;",
        "    unit++;",
        "  }",
        '  const text = unit === 0 ? String(value) : value.toFixed(1).replace(/\\.0$/, "");',
        "  return `${text} ${UNITS[unit]}`;",
        "}",
      ]),
      added("src/lib/formatBytes.test.ts", [
        'import { expect, it } from "vitest";',
        'import { formatBytes } from "./formatBytes.js";',
        "",
        'it("formats sizes", () => {',
        '  expect(formatBytes(0)).toBe("0 B");',
        '  expect(formatBytes(512)).toBe("512 B");',
        '  expect(formatBytes(1536)).toBe("1.5 KB");',
        '  expect(formatBytes(1024 * 1024)).toBe("1 MB");',
        '  expect(formatBytes(-1)).toBe("0 B");',
        "});",
      ]),
    ],
    expected: [],
  },
  {
    id: "clean-ts-paginate-fix",
    title: "Fix paginate returning one item too many",
    body: "Each page had size + 1 items, so the last item of a page showed again at the top of the next.",
    files: [
      modified("src/lib/paginate.ts", [
        {
          oldStart: 8,
          newStart: 8,
          lines: [
            " export function paginate<T>(items: T[], page: number, size: number): Page<T> {",
            "   const start = page * size;",
            "-  const end = start + size + 1;",
            "+  const end = start + size;",
            "   return {",
            "     items: items.slice(start, end),",
            "     page,",
          ],
        },
      ]),
    ],
    expected: [],
  },
  {
    id: "clean-docs-readme",
    title: "Docs: setup steps and debug logging",
    body: "README only.",
    files: [
      modified("README.md", [
        {
          oldStart: 12,
          newStart: 12,
          lines: [
            " ## Running locally",
            " ",
            "-Run `npm start` and open http://localhost:3000.",
            "+Run `npm install`, then `npm start`, and open http://localhost:3000.",
            "+Set `LOG_LEVEL=debug` to log every request.",
          ],
        },
      ]),
    ],
    expected: [],
  },
];

// Pairs change both sides of a contract. Keep the fixed variants in the same
// evaluation to penalize warnings based only on file names or the API change.
for (const [id, title, producer, broken, correct, note] of [
  [
    "duration",
    "Change session TTL to milliseconds",
    "export const ttlMs = 60_000;",
    "return nowMs + ttlMs * 1000;",
    "return nowMs + ttlMs;",
    "The session must expire in 60 seconds. The caller multiplies milliseconds again.",
  ],
  [
    "page",
    "Switch the storage reader to zero-based pages",
    "export function offset(index: number) { return index * 20; }",
    "return offset(page);",
    "return offset(page - 1);",
    "The public API takes one-based page numbers. Page 1 skips the first twenty rows.",
  ],
  [
    "tax",
    "Return tax as a fraction",
    "export const taxRate = 0.1;",
    "return subtotal * taxRate / 100;",
    "return subtotal * taxRate;",
    "The tax amount should be 10 percent of subtotal. The caller divides the fraction twice.",
  ],
  [
    "retry",
    "Include the first delivery in the attempt limit",
    "export const maxAttempts = 3;",
    "return attempts <= maxAttempts;",
    "return attempts < maxAttempts;",
    "attempts is the number of completed deliveries. Retrying after three allows a fourth delivery.",
  ],
] as const) {
  const name = producer.split(" ")[2]!.split("(")[0]!;
  const args = { duration: "nowMs", page: "page", tax: "subtotal", retry: "attempts" }[id];
  for (const clean of [true, false]) {
    const statement = clean ? correct : broken;
    REVIEWER_EVAL_CASES.push({
      id: (clean ? "clean-" : "") + "contract-" + id,
      title:
        (clean ? "Migrate caller and producer together — " : "Update shared contract — ") + title,
      body: note.split(".")[0] + ".",
      files: [
        added("src/contract.ts", [producer]),
        added("src/caller.ts", [
          `import { ${name} } from "./contract";`,
          `export function calculate(${args}: number) {`,
          "  " + statement,
          "}",
        ]),
      ],
      expected: clean ? [] : [{ path: "src/caller.ts", contains: statement, note }],
    });
  }
}
