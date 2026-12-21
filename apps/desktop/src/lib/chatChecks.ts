import {
  canonicalToolCall,
  isLintCommand,
  isTypecheckCommand,
  isTestCommand,
  toolCallPassed,
  toolCallCommand,
  type ToolCall,
} from "@locus/shared";

export const categories = ["Tests", "Types", "Lint", "Build", "Browser"] as const;
export type Check = {
  category: (typeof categories)[number];
  command: string;
  passed: boolean;
  output: string;
  outdated?: boolean;
};

export function commandCheck(call: ToolCall): Check | undefined {
  const command = toolCallCommand(call);
  if (
    !command ||
    call.approval === "denied" ||
    call.approval === "needed" ||
    !(call.finishedAt || call.error || call.result !== undefined)
  )
    return;
  const category = checkCategory(command);
  if (category)
    return {
      category,
      command,
      passed: toolCallPassed(call),
      output: call.error || call.result || "No output recorded",
    };
}

export function latestChecks<T extends { command: string }>(runs: T[]): T[] {
  return [...new Map(runs.map((run) => [run.command, run])).values()];
}

// Use transcript order when a provider omits timestamps. A check that overlaps
// a write cannot establish that it tested the resulting files.
export function recordedChecks(entries: { call: ToolCall; id: string }[]) {
  let lastEdit = -1;
  let editedAt = 0;
  entries.forEach(({ call }, index) => {
    if (
      !toolCallPassed(call) ||
      call.approval === "denied" ||
      call.approval === "needed" ||
      (!call.finishedAt && call.result === undefined)
    )
      return;
    if (
      !["file_write", "apply_patch", "code_rename"].includes(
        canonicalToolCall(call.name, call.arguments).name,
      )
    )
      return;
    lastEdit = index;
    editedAt = Math.max(editedAt, Date.parse(call.finishedAt ?? "") || 0);
  });
  return entries.flatMap(({ call, id }, index) => {
    const check = commandCheck(call);
    if (!check) return [];
    const started = Date.parse(call.startedAt);
    const outdated = check.passed && (index < lastEdit || started < editedAt);
    return [{ ...check, id, ...(outdated ? { outdated: true } : {}) }];
  });
}

export function checkCategory(command: string): Check["category"] | undefined {
  return /\b(playwright test|cypress run|test:e2e)\b/i.test(command)
    ? "Browser"
    : isTestCommand(command)
      ? "Tests"
      : isTypecheckCommand(command)
        ? "Types"
        : isLintCommand(command)
          ? "Lint"
          : /\b(?:(?:npm|pnpm|bun|yarn) (?:run )?build|(?:cargo|go|vite|dotnet) build)\b/.test(
                command,
              )
            ? "Build"
            : undefined;
}
