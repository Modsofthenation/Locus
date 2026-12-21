import { execCommandsFromArgs } from "./execGuard.js";

const UNSAFE =
  /\b(git\s+(commit|push|checkout|switch|merge|rebase|reset|clean|stash|branch|tag|remote|config|filter-branch)|npm\s+i(nstall)?\b|pnpm\s+i(nstall)?\b|yarn\s+add\b|pip\s+install\b|rm\b|mv\b|cp\b|chmod\b|chown\b|mkdir\b|touch\b|tee\b|sed\s+-i\b|apply_patch|file_write|docker\b|ssh\b|scp\b|npm\s+publish\b)\b/i;

const REDIRECT_WRITE = /(?:^|[^*])>{1,2}\s*(?!\/dev\/null\b)/;
const SHELL_EXPAND = /[`$]|\$\(/;
const FIND_MUTATE = /\bfind\b/i;
const FIND_MUTATE_FLAG = /-(?:delete|exec|ok)\b/i;

const SAFE = [
  /^(npm|pnpm|yarn)\s+(test|run\s+test|run\s+lint)\b/i,
  /^(npx|pnpm\s+exec|yarn\s+dlx)\s+(vitest|jest|eslint)\b(?!.*--fix)/i,
  /^vitest\b/i,
  /^pytest\b/i,
  /^cargo\s+test\b/i,
  /^go\s+test\b/i,
  /^make\s+test\b/i,
  /^tsc\b.*--noEmit\b/i,
  /^eslint\b(?!.*--fix)/i,
  /^git\s+(status|diff|log|show|blame|rev-parse|ls-files)\b/i,
  /^(ls|pwd|rg|grep|find|wc|cat|head|tail|file|stat|test|\[)\b/i,
];

/** Plan mode may run tests and read-only exec. Mutation stays on the checklist. */
export function isPlanSafeExec(command: string): boolean {
  const text = command.replace(/\s+/g, " ").trim();
  if (!text) return false;
  if (SHELL_EXPAND.test(text)) return false;
  const parts = text
    .split(/\s*(?:&&|\|\||;|\||&)\s*/)
    .map((part) => part.trim())
    .filter(Boolean);
  return parts.length > 0 && parts.every(isPlanSafeExecPart);
}

function isPlanSafeExecPart(text: string): boolean {
  if (!text) return false;
  if (UNSAFE.test(text) || REDIRECT_WRITE.test(text)) return false;
  if (FIND_MUTATE.test(text) && FIND_MUTATE_FLAG.test(text)) return false;
  return SAFE.some((re) => re.test(text));
}

export function planExecCommandsAreSafe(args?: Record<string, unknown>): boolean {
  const commands = execCommandsFromArgs(args ?? {});
  return commands.length > 0 && commands.every(isPlanSafeExec);
}

const READ_ONLY = [
  /^git\s+(status|diff|log|show|blame|rev-parse|ls-files)\b/i,
  /^(ls|pwd|rg|grep|find|wc|cat|head|tail|file|stat)\b/i,
];

/**
 * Exec that only reads the workspace (git diff, rg, ls, cat …), so it can run beside other reads.
 * Narrower than plan-mode safe: tests and linters are left out because they write caches and use CPU.
 */
export function execCommandsAreReadOnly(args?: Record<string, unknown>): boolean {
  const commands = execCommandsFromArgs(args ?? {});
  return (
    commands.length > 0 &&
    commands.every((command) => {
      if (!isPlanSafeExec(command)) return false;
      const text = command.replace(/\s+/g, " ").trim();
      return text
        .split(/\s*(?:&&|\|\||;|\||&)\s*/)
        .filter(Boolean)
        .every((part) => READ_ONLY.some((re) => re.test(part)));
    })
  );
}

/** The test runner of a plain Node project (the bundled sample runs `node --test`). */
const NODE_TEST = /^node\s+--test\b/i;
/** A path that leaves the checkout: absolute, home-relative or climbing out with `..`. */
const LEAVES_CHECKOUT = /(?:^|[\s=:'"])(?:\/|~|[A-Za-z]:[\\/])|(?:^|[\s/\\'"=])\.\.(?:[\\/]|$|\s)/;

function staysInCheckout(text: string): boolean {
  return !LEAVES_CHECKOUT.test(text);
}

/**
 * Exec a sandboxed attempt may run without asking: reads (ls, cat, rg, git diff/status) and
 * test runs (npm test, node --test), all relative to its own checkout. No absolute, `~` or `..`
 * paths, no `cwd` outside the checkout, so it cannot read the rest of the machine.
 */
export function execIsCheckoutReadOrTest(args?: Record<string, unknown>): boolean {
  const cwd = typeof args?.cwd === "string" ? args.cwd.trim() : "";
  if (cwd && !staysInCheckout(cwd)) return false;
  const commands = execCommandsFromArgs(args ?? {});
  return (
    commands.length > 0 &&
    commands.every((command) => {
      const text = command.replace(/\s+/g, " ").trim();
      if (!staysInCheckout(text)) return false;
      if (isPlanSafeExec(text)) return true;
      if (SHELL_EXPAND.test(text) || REDIRECT_WRITE.test(text)) return false;
      const parts = text.split(/\s*(?:&&|\|\||;|\||&)\s*/).filter(Boolean);
      return (
        parts.length > 0 && parts.every((part) => NODE_TEST.test(part) || isPlanSafeExecPart(part))
      );
    })
  );
}
