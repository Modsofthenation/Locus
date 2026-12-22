import { describe, expect, it } from "vitest";
import {
  CODING_LOOP_HABIT,
  CODING_SEARCH_WANDER_ROUNDS,
  isCodingMutateTool,
  isDeleteOnlyCodingMutate,
  isScratchCodingMutate,
  isCodingVerifyCall,
  foldCodingVerifyFlags,
  wroteAgentCanvas,
  looksLikeVerifyCommand,
  SEARCH_WANDER_NUDGE,
  shouldNudgeSearchWander,
  shouldNudgeVerify,
  VERIFY_NUDGE,
  codingVerifyNeedsHuman,
  codingFailedVerifyNeedsHuman,
  codingTurnNeedsHuman,
  CODING_VERIFY_NEEDS_HUMAN,
  CODING_FAILED_VERIFY_NEEDS_HUMAN,
  matchesVerifyCommand,
  MAX_RED_VERIFY_NUDGES,
  codingTurnVerifyFlags,
  shellSegments,
  shouldNudgeRedVerify,
} from "./codingLoop.js";
import { isWorkspaceSearchTool } from "./opsRouting.js";

describe("coding loop walls", () => {
  it("classifies mutate, verify, and search tools", () => {
    expect(isCodingMutateTool("apply_patch")).toBe(true);
    expect(isCodingMutateTool("Write")).toBe(true);
    expect(isCodingMutateTool("StrReplace")).toBe(true);
    expect(isCodingMutateTool("searchReplace")).toBe(true);
    expect(isCodingMutateTool("file_read")).toBe(false);
    expect(looksLikeVerifyCommand("npm test")).toBe(true);
    expect(looksLikeVerifyCommand("pnpm test -- src/add.test.ts")).toBe(true);
    expect(
      looksLikeVerifyCommand(
        "/bin/bash -lc 'npm run test --ignore-scripts -- --testPathPattern=Template'",
      ),
    ).toBe(true);
    expect(looksLikeVerifyCommand("pytest -q")).toBe(true);
    expect(
      looksLikeVerifyCommand("docker exec web python3 ./manage.py test shop.tests.test_models"),
    ).toBe(true);
    expect(looksLikeVerifyCommand("python3 -m pytest -q")).toBe(true);
    expect(looksLikeVerifyCommand("python3 -m flake8 src/store.py")).toBe(true);
    expect(looksLikeVerifyCommand("rg FAIL src")).toBe(false);
    expect(isCodingVerifyCall("exec", { command: "npm test" })).toBe(true);
    expect(isCodingVerifyCall("Shell", { command: "npm test" })).toBe(true);
    expect(
      isCodingVerifyCall("tool", {
        command: "docker exec web python3 ./manage.py test shop.tests.test_models",
      }),
    ).toBe(true);
    expect(isCodingVerifyCall("tool", { path: "README.md" })).toBe(false);
    expect(isCodingVerifyCall("git_push")).toBe(true);
    expect(isCodingVerifyCall("exec", { command: "rg boom" })).toBe(false);
    expect(
      foldCodingVerifyFlags([
        { name: "apply_patch", arguments: { patch: "diff" } },
        { name: "exec", arguments: { command: "npm test" } },
      ]),
    ).toEqual({ mutated: true, verified: true, verifyFailed: false });
    expect(
      foldCodingVerifyFlags([{ name: "apply_patch", arguments: { patch: "more" } }], {
        mutated: true,
        verified: true,
      }),
    ).toEqual({ mutated: true, verified: false, verifyFailed: false });
    expect(
      foldCodingVerifyFlags(
        [
          {
            name: "apply_patch",
            arguments: { changes: [{ path: "src/react-dom-shim.js", kind: "delete" }] },
          },
        ],
        { mutated: true, verified: true },
      ),
    ).toEqual({ mutated: true, verified: true, verifyFailed: false });
    expect(
      isDeleteOnlyCodingMutate({
        name: "apply_patch",
        arguments: { changes: [{ path: "src/react-dom-shim.js", kind: "delete" }] },
      }),
    ).toBe(true);
    expect(
      isDeleteOnlyCodingMutate({
        name: "apply_patch",
        arguments: { value: [{ path: "src/react-dom-shim.js", kind: "delete" }] },
      }),
    ).toBe(true);
    expect(
      isDeleteOnlyCodingMutate({
        name: "apply_patch",
        arguments: { changes: [{ path: "src/add.ts", kind: "update" }] },
      }),
    ).toBe(false);
    expect(
      isDeleteOnlyCodingMutate({
        name: "apply_patch",
        arguments: { patch: "*** Delete File: src/react-dom-shim.js\n" },
      }),
    ).toBe(true);
    expect(
      isScratchCodingMutate({
        name: "apply_patch",
        arguments: { path: "/tmp/pr-body.md", text: "## Summary\n" },
      }),
    ).toBe(true);
    expect(
      isScratchCodingMutate({
        name: "apply_patch",
        arguments: { path: "src/store.py", oldStr: "a", newStr: "b" },
      }),
    ).toBe(false);
    expect(
      foldCodingVerifyFlags([
        { name: "apply_patch", arguments: { path: "src/store.py" } },
        {
          name: "exec",
          arguments: {
            command: "docker exec web python3 ./manage.py test shop.tests.test_models",
          },
        },
        { name: "apply_patch", arguments: { path: "/tmp/pr-body.md", text: "body" } },
      ]),
    ).toEqual({ mutated: true, verified: true, verifyFailed: false });
    expect(isWorkspaceSearchTool("grep")).toBe(true);
    expect(isWorkspaceSearchTool("Grep")).toBe(true);
    expect(isWorkspaceSearchTool("search")).toBe(true);
    expect(isWorkspaceSearchTool("exec")).toBe(true);
    expect(isWorkspaceSearchTool("exec", { command: "cat src/a.ts" })).toBe(true);
    expect(isWorkspaceSearchTool("exec", { command: "npm test" })).toBe(false);
  });

  it.each([
    ["What features would you add?", false],
    ["What further improvements can we make?", false],
    ["Explain the current flow and recommend fixes", false],
    ["Can you implement it? No edits yet.", false],
    ["Fix the login issue", true],
    ["Can we also fix the modal?", true],
    ["Review this file, then implement the change.", true],
  ] as const)("gates editing reminders on the request %s", (prompt, expected) => {
    expect(shouldNudgeSearchWander({ prompt, isCoding: true, searchRounds: 4, nudges: 0 })).toBe(
      expected,
    );
    expect(shouldNudgeSearchWander({ prompt, isCoding: true, searchRounds: 0, nudges: 1 })).toBe(
      expected,
    );
  });

  it("nudges a search streak and unverified edits", () => {
    const wander = {
      isCoding: true,
      mutated: false,
      searchRounds: CODING_SEARCH_WANDER_ROUNDS,
      nudges: 0,
    };
    expect(shouldNudgeSearchWander(wander)).toBe(true);
    expect(shouldNudgeSearchWander({ ...wander, searchRounds: 2 })).toBe(false);
    expect(shouldNudgeSearchWander({ ...wander, mutated: true })).toBe(false);
    expect(shouldNudgeSearchWander({ ...wander, verified: true })).toBe(false);
    expect(shouldNudgeSearchWander({ ...wander, namedOps: true })).toBe(false);
    expect(shouldNudgeSearchWander({ ...wander, isReview: true })).toBe(false);
    expect(shouldNudgeSearchWander({ ...wander, searchRounds: 0, nudges: 1 })).toBe(true);
    expect(shouldNudgeSearchWander({ ...wander, searchRounds: 0, nudges: 2 })).toBe(false);
    expect(shouldNudgeVerify({ isCoding: true, mutated: true, verified: false, nudges: 1 })).toBe(
      true,
    );
    expect(shouldNudgeVerify({ isCoding: true, mutated: true, verified: false, nudges: 2 })).toBe(
      false,
    );
    expect(shouldNudgeVerify({ isCoding: true, mutated: true, verified: false, nudges: 0 })).toBe(
      true,
    );
    expect(shouldNudgeVerify({ isCoding: true, mutated: true, verified: true, nudges: 0 })).toBe(
      false,
    );
    expect(shouldNudgeVerify({ isCoding: true, mutated: false, verified: false, nudges: 0 })).toBe(
      false,
    );
    expect(wroteAgentCanvas([{ name: "canvas_write" }])).toBe(true);
    expect(wroteAgentCanvas([{ name: "canvas_write", error: "too big" }])).toBe(false);
    expect(foldCodingVerifyFlags([{ name: "canvas_write" }]).mutated).toBe(false);
    expect(SEARCH_WANDER_NUDGE).toMatch(/apply_patch/);
    expect(VERIFY_NUDGE).toMatch(/did not run tests/);
    expect(CODING_LOOP_HABIT).toMatch(/before claiming done/);
  });

  it("does not ship a coding turn that mutated without tests", () => {
    expect(CODING_VERIFY_NEEDS_HUMAN).toMatch(/tests/);
    expect(
      codingVerifyNeedsHuman([
        { role: "user", content: "fix add" },
        {
          role: "assistant",
          toolCalls: [{ name: "apply_patch", arguments: { patch: "diff" } }],
        },
      ]),
    ).toBe(true);
    expect(
      codingVerifyNeedsHuman([
        { role: "user", content: "fix add" },
        {
          role: "assistant",
          toolCalls: [
            { name: "file_write", arguments: { path: "src/a.ts" } },
            { name: "exec", arguments: { command: "npm test" } },
          ],
        },
      ]),
    ).toBe(false);
    expect(
      codingVerifyNeedsHuman([
        { role: "user", content: "fix add" },
        { role: "assistant", toolCalls: [{ name: "grep", arguments: { pattern: "TODO" } }] },
      ]),
    ).toBe(false);
    expect(
      codingVerifyNeedsHuman([
        { role: "user", content: "fix add" },
        {
          role: "assistant",
          toolCalls: [{ name: "apply_patch", arguments: { patch: "diff" } }],
        },
        { role: "user", content: "thanks" },
        { role: "assistant", content: "anytime" },
      ]),
    ).toBe(false);
    expect(
      codingVerifyNeedsHuman([
        { role: "user", content: "fix add" },
        {
          role: "assistant",
          toolCalls: [
            { name: "apply_patch", arguments: { patch: "diff" } },
            { name: "exec", arguments: { command: "npm test" } },
            { name: "apply_patch", arguments: { patch: "more" } },
          ],
        },
      ]),
    ).toBe(true);
    expect(
      codingTurnNeedsHuman([
        { role: "user", content: "fix add" },
        {
          role: "assistant",
          toolCalls: [
            { name: "apply_patch", arguments: { path: "src/add.ts" } },
            {
              name: "exec",
              arguments: {
                command: "/bin/bash -lc 'npm run test --ignore-scripts -- --testPathPattern=add'",
              },
            },
            {
              name: "apply_patch",
              arguments: { changes: [{ path: "src/react-dom-shim.js", kind: "delete" }] },
            },
          ],
        },
      ]),
    ).toBeUndefined();
  });

  it("does not ship a coding turn whose last tests failed", () => {
    expect(CODING_FAILED_VERIFY_NEEDS_HUMAN).toMatch(/never passed/);
    const failed = [
      { role: "user", content: "fix add" },
      {
        role: "assistant",
        toolCalls: [
          { name: "apply_patch", arguments: { patch: "diff" } },
          {
            name: "exec",
            arguments: { command: "npm test" },
            error: "FAIL src/add.test.js\ntests failed\n(exit 1)",
          },
        ],
      },
    ];
    expect(codingFailedVerifyNeedsHuman(failed)).toBe(true);
    expect(codingTurnNeedsHuman(failed)).toBe(CODING_FAILED_VERIFY_NEEDS_HUMAN);
    expect(
      codingFailedVerifyNeedsHuman([
        { role: "user", content: "fix add" },
        {
          role: "assistant",
          toolCalls: [
            { name: "file_write", arguments: { path: "src/a.ts" } },
            { name: "exec", arguments: { command: "npm test" } },
          ],
        },
      ]),
    ).toBe(false);
    expect(
      codingFailedVerifyNeedsHuman([
        { role: "user", content: "fix add" },
        {
          role: "assistant",
          toolCalls: [
            {
              name: "exec",
              arguments: { command: "npm test" },
              error: "FAIL src/add.test.js\ntests failed",
            },
            { name: "exec", arguments: { command: "npm test" } },
          ],
        },
      ]),
    ).toBe(false);
    expect(
      codingFailedVerifyNeedsHuman([
        { role: "user", content: "fix add" },
        {
          role: "assistant",
          toolCalls: [
            {
              name: "git_push",
              error: "Harness blocked git_push: tests failed.\nFAIL src/a.test.ts",
            },
          ],
        },
      ]),
    ).toBe(true);
    expect(
      codingFailedVerifyNeedsHuman([
        { role: "user", content: "fix add" },
        {
          role: "assistant",
          toolCalls: [
            { name: "apply_patch", arguments: { patch: "diff" } },
            {
              name: "exec",
              arguments: { command: "npm test" },
              error: "FAIL src/add.test.js",
            },
            { name: "apply_patch", arguments: { patch: "retry" } },
          ],
        },
      ]),
    ).toBe(true);
    expect(
      codingFailedVerifyNeedsHuman([
        { role: "user", content: "fix add" },
        {
          role: "assistant",
          toolCalls: [
            {
              name: "exec",
              arguments: { command: "npm test" },
              error: "FAIL src/add.test.js",
            },
          ],
        },
        { role: "user", content: "thanks" },
        { role: "assistant", content: "anytime" },
      ]),
    ).toBe(false);
    expect(
      codingTurnNeedsHuman([
        { role: "user", content: "fix add" },
        { role: "assistant", toolCalls: [{ name: "apply_patch", arguments: { patch: "diff" } }] },
      ]),
    ).toBe(CODING_VERIFY_NEEDS_HUMAN);
  });
});

describe("configured verify commands", () => {
  const verifyCommands = ["./scripts/check.sh --fast", "bazel test //...", "dotnet test"];

  it("matches the configured program and sub-command in any shell segment", () => {
    expect(matchesVerifyCommand("./scripts/check.sh --fast", verifyCommands)).toBe(true);
    expect(matchesVerifyCommand("scripts/check.sh", verifyCommands)).toBe(true);
    expect(matchesVerifyCommand("cd svc && bazel test //svc/...", verifyCommands)).toBe(true);
    expect(matchesVerifyCommand("CI=1 dotnet test --no-build | tee log", verifyCommands)).toBe(
      true,
    );
    expect(matchesVerifyCommand("bazel build //...", verifyCommands)).toBe(false);
    expect(matchesVerifyCommand("dotnet build", verifyCommands)).toBe(false);
    expect(matchesVerifyCommand("echo dotnet test", verifyCommands)).toBe(false);
    expect(matchesVerifyCommand("dotnet test", [])).toBe(false);
  });

  it("counts a custom command as verification only when configured", () => {
    expect(looksLikeVerifyCommand("bazel test //...")).toBe(false);
    expect(looksLikeVerifyCommand("bazel test //...", { verifyCommands })).toBe(true);
    const calls = [
      { name: "apply_patch", arguments: { patch: "diff" } },
      { name: "exec", arguments: { command: "bazel test //pkg:all" } },
    ];
    expect(foldCodingVerifyFlags(calls)).toEqual({
      mutated: true,
      verified: false,
      verifyFailed: false,
    });
    expect(foldCodingVerifyFlags(calls, {}, { verifyCommands })).toEqual({
      mutated: true,
      verified: true,
      verifyFailed: false,
    });
    const messages = [
      { role: "user", content: "fix it" },
      { role: "assistant", toolCalls: calls },
    ];
    expect(codingTurnNeedsHuman(messages)).toBe(CODING_VERIFY_NEEDS_HUMAN);
    expect(codingTurnNeedsHuman(messages, { verifyCommands })).toBeUndefined();
    expect(
      codingTurnNeedsHuman(
        [
          { role: "user", content: "fix it" },
          {
            role: "assistant",
            toolCalls: [calls[0]!, { ...calls[1]!, error: "exit 3" }],
          },
        ],
        { verifyCommands },
      ),
    ).toBe(CODING_FAILED_VERIFY_NEEDS_HUMAN);
  });
});

describe("verify means running tests, not naming them", () => {
  it("splits on unquoted separators only", () => {
    expect(shellSegments("cd app && npm test | tee out.txt; echo done")).toEqual([
      "cd app",
      "npm test",
      "tee out.txt",
      "echo done",
    ]);
    expect(shellSegments('grep -E "jest|vitest" package.json || true')).toEqual([
      'grep -E "jest|vitest" package.json',
      "true",
    ]);
  });

  it("does not count searches, prints or git that mention a test runner", () => {
    expect(looksLikeVerifyCommand("grep -rn vitest src")).toBe(false);
    expect(looksLikeVerifyCommand('grep -E "jest|vitest" package.json')).toBe(false);
    expect(looksLikeVerifyCommand("cat jest.config.js")).toBe(false);
    expect(looksLikeVerifyCommand('echo "run npm test next"')).toBe(false);
    expect(looksLikeVerifyCommand('git commit -m "fix pytest fixture"')).toBe(false);
    expect(looksLikeVerifyCommand("ls node_modules/.bin/vitest")).toBe(false);
    expect(isCodingVerifyCall("exec", { command: "rg -l jest ." })).toBe(false);
  });

  it("still counts real runs, including after cd, env and wrappers", () => {
    expect(looksLikeVerifyCommand("cd packages/core && npm test")).toBe(true);
    expect(looksLikeVerifyCommand("CI=1 npx vitest run src/a.test.ts")).toBe(true);
    expect(looksLikeVerifyCommand("npm test 2>&1 | tail -40")).toBe(true);
    expect(looksLikeVerifyCommand("sudo -E pytest -q")).toBe(true);
    expect(looksLikeVerifyCommand("bash -lc 'cd app && go test ./...'")).toBe(true);
  });
});

describe("red tests: the done contract", () => {
  const edit = { name: "apply_patch", arguments: { patch: "diff" } };
  const red = {
    name: "exec",
    arguments: { command: "npm test" },
    error: "FAIL a.test.js (exit 1)",
  };
  const green = { name: "exec", arguments: { command: "npm test" } };

  it("tracks whether the last test run since the last edit failed", () => {
    expect(foldCodingVerifyFlags([edit, red])).toEqual({
      mutated: true,
      verified: true,
      verifyFailed: true,
    });
    expect(foldCodingVerifyFlags([edit, red, green]).verifyFailed).toBe(false);
    // Editing after red hands over to the plain verify nudge.
    expect(foldCodingVerifyFlags([edit, red, edit])).toEqual({
      mutated: true,
      verified: false,
      verifyFailed: false,
    });
    // Prior state carries across rounds.
    expect(
      foldCodingVerifyFlags([], { mutated: true, verified: true, verifyFailed: true }),
    ).toEqual({ mutated: true, verified: true, verifyFailed: true });
    // A failed push is the test gate's business, not a red test run.
    expect(
      foldCodingVerifyFlags([edit, green, { name: "git_push", error: "rejected" }]).verifyFailed,
    ).toBe(false);
  });

  it("reads the whole turn since the last user message", () => {
    expect(
      codingTurnVerifyFlags([
        { role: "user", content: "old" },
        { role: "assistant", toolCalls: [edit, red] },
        { role: "user", content: "fix add" },
        { role: "assistant", toolCalls: [edit] },
        { role: "assistant", toolCalls: [red] },
      ]).verifyFailed,
    ).toBe(true);
    expect(
      codingTurnVerifyFlags([
        { role: "user", content: "fix add" },
        { role: "assistant", toolCalls: [edit, green] },
      ]).verifyFailed,
    ).toBe(false);
  });

  it("nudges a stop on red, bounded", () => {
    const base = { isCoding: true, verified: true, verifyFailed: true, nudges: 0 };
    expect(shouldNudgeRedVerify(base)).toBe(true);
    expect(shouldNudgeRedVerify({ ...base, nudges: MAX_RED_VERIFY_NUDGES })).toBe(false);
    expect(shouldNudgeRedVerify({ ...base, verifyFailed: false })).toBe(false);
    expect(shouldNudgeRedVerify({ ...base, isCoding: false })).toBe(false);
    expect(shouldNudgeRedVerify({ ...base, planTurn: true })).toBe(false);
    expect(shouldNudgeRedVerify({ ...base, stopped: true })).toBe(false);
  });
});
