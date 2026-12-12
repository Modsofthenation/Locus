/**
 * Cross-repo impact (`crossRepoImpact`): the contracts a PR changes that other code may depend on
 * (exported symbols, HTTP routes, event and topic names, schema fields, environment keys), read
 * from the diff with line regexes; a `git grep -E` pattern for each; and the fenced "Uses in other
 * repos" section built from what the grep found in the other linked repos. Pure: the clones and
 * the grep are in `apps/server/src/slack/reviewerCrossRepo.ts`.
 */
import { wrapUntrusted } from "../untrusted.js";
import type { PullFile } from "./repo.js";
import { reviewPathMatchesGlob } from "./slackReviewDiff.js";
import { DEFAULT_REVIEW_IGNORE_GLOBS } from "./slackReviewerConfig.js";

export type SlackReviewContractKind = "symbol" | "route" | "event" | "schema-field" | "config-key";
export type SlackReviewContractChange = "removed" | "renamed" | "signature";

/** Something the PR changes that code in another repo may use. */
export interface SlackReviewContract {
  kind: SlackReviewContractKind;
  /** The name now (the new name of a rename). */
  name: string;
  /** A rename's old name: what other repos still use. */
  oldName?: string;
  /** File in this PR that changed it. */
  path: string;
  /** Head line of the new declaration, or base line of a removed one. */
  line: number;
  change: SlackReviewContractChange;
  /** A signature change: the declaration as it is now, trimmed. */
  signature?: string;
}

/** One line in another linked repo that uses a contract's old name. */
export interface SlackReviewCrossRepoHit {
  /** Index into the contracts the search was run for. */
  contract: number;
  /** `owner/repo`. */
  repo: string;
  path: string;
  line: number;
  text: string;
}

/** Characters of the fenced uses (`buildSlackReviewCrossRepo`). */
export const SLACK_REVIEW_CROSS_REPO_MAX_CHARS = 4_000;
const HIT_TEXT_MAX = 160;
const SIGNATURE_MAX = 160;

/** The name other repos use: a rename's old name, else the name. */
export function slackReviewContractSearchName(contract: SlackReviewContract): string {
  return contract.oldName ?? contract.name;
}

// ---------------------------------------------------------------------------------------------
// Names too generic to search for

/** Compared lower-case. Common words, framework names and DOM / stream events. */
const GENERIC_NAMES = new Set(
  [
    "get",
    "set",
    "put",
    "post",
    "id",
    "ids",
    "data",
    "index",
    "name",
    "type",
    "types",
    "value",
    "values",
    "key",
    "keys",
    "list",
    "item",
    "items",
    "main",
    "init",
    "run",
    "start",
    "stop",
    "close",
    "open",
    "create",
    "update",
    "delete",
    "remove",
    "handler",
    "handle",
    "default",
    "config",
    "options",
    "opts",
    "props",
    "state",
    "error",
    "errors",
    "result",
    "results",
    "response",
    "request",
    "status",
    "message",
    "event",
    "events",
    "user",
    "users",
    "test",
    "tests",
    "setup",
    "render",
    "app",
    "client",
    "server",
    "service",
    "string",
    "number",
    "object",
    "array",
    "new",
    "load",
    "save",
    "read",
    "write",
    "send",
    "fetch",
    "parse",
    "format",
    "build",
    "make",
    "call",
    "next",
    "done",
    "info",
    "debug",
    "warn",
    "log",
    "logger",
    "utils",
    "util",
    "helpers",
    "constants",
    "params",
    "query",
    "body",
    "text",
    "title",
    "description",
    "count",
    "size",
    "length",
    "time",
    "date",
    "created",
    "updated",
    "click",
    "change",
    "input",
    "submit",
    "end",
    "ready",
    "connect",
    "connection",
    "disconnect",
    "exit",
    "finish",
    "drain",
    "timeout",
    "path",
    "port",
    "host",
    "home",
    "node_env",
    "env",
    "ci",
    "tz",
    "lang",
    "pwd",
    "shell",
    "term",
    "tmpdir",
    "hostname",
  ].map((row) => row.toLowerCase()),
);

/** Routes too common to mean one service's endpoint. */
const GENERIC_ROUTES = new Set(["/", "/api", "/v1", "/v2", "/v3", "/index", "*", "/*"]);

/** JSON Schema / OpenAPI keywords, never a field name. */
const SCHEMA_KEYWORDS = new Set([
  "properties",
  "items",
  "type",
  "required",
  "definitions",
  "$defs",
  "allof",
  "anyof",
  "oneof",
  "not",
  "enum",
  "format",
  "description",
  "default",
  "example",
  "examples",
  "nullable",
  "additionalproperties",
  "pattern",
  "minimum",
  "maximum",
  "minlength",
  "maxlength",
  "title",
  "$ref",
  "schema",
  "content",
]);

/** A name too generic or short to search for (also used by `docsDrift`). */
export function slackReviewGenericName(kind: SlackReviewContractKind, name: string): boolean {
  if (kind === "route") return GENERIC_ROUTES.has(name.replace(/\/+$/, "") || "/");
  const lower = name.toLowerCase();
  if (GENERIC_NAMES.has(lower)) return true;
  if (name.length < 4) return true;
  // One short lower-case word ("refresh", "client") is in too much unrelated code.
  if (kind === "symbol" && /^[a-z]+$/.test(name) && name.length < 8) return true;
  return false;
}

/** Characters a searchable name may have; anything else is skipped, not escaped into a grep. */
const SAFE_NAME = /^[\w$.:/{}<>-]{1,120}$/;

// ---------------------------------------------------------------------------------------------
// Declarations on one side of the diff

interface Decl {
  kind: SlackReviewContractKind;
  /** Sub-kind for pairing a rename: `function`, `class`, `field`, … */
  sort: string;
  name: string;
  /** Normalized signature; empty when the kind has none. */
  sig: string;
  /** The declaration line, trimmed, for the section. */
  shown: string;
  line: number;
  hunk: number;
  /** Proto field number: a renamed field keeps it. */
  tag?: string;
}

interface SideLine {
  text: string;
  line: number;
  changed: boolean;
}

type Lang = "ts" | "py" | "go" | "java" | "kotlin" | "proto" | "graphql" | "schema" | "other";

function langOf(path: string): Lang {
  const lower = path.toLowerCase();
  const base = lower.split("/").at(-1) ?? lower;
  if (/\.(?:[cm]?[jt]sx?|d\.ts)$/.test(base)) return "ts";
  if (base.endsWith(".py")) return "py";
  if (base.endsWith(".go")) return "go";
  if (base.endsWith(".java")) return "java";
  if (/\.kts?$/.test(base)) return "kotlin";
  if (base.endsWith(".proto")) return "proto";
  if (/\.(?:graphqls?|gql)$/.test(base)) return "graphql";
  if (/\.(?:json|ya?ml)$/.test(base) && /schema|openapi|swagger/.test(lower)) return "schema";
  return "other";
}

/** Code that ships: not tests, fixtures, generated or vendored files (also used by `docsDrift`). */
export function slackReviewContractFile(path: string): boolean {
  const lower = path.toLowerCase();
  if (DEFAULT_REVIEW_IGNORE_GLOBS.some((glob) => reviewPathMatchesGlob(path, glob))) return false;
  if (/(^|\/)(?:node_modules|vendor|dist|build|target|__generated__|generated)\//.test(lower))
    return false;
  if (/(^|\/)(?:__tests__|__mocks__|tests?|spec|fixtures?|testdata|e2e)\//.test(lower))
    return false;
  if (/\.(?:test|spec|stories)\.[a-z]+$/.test(lower)) return false;
  if (/_test\.go$/.test(lower) || /(^|\/)test_[^/]*\.py$/.test(lower)) return false;
  return true;
}

function norm(text: string): string {
  return text
    .replace(/\s+/g, " ")
    .replace(/\s*([(),:<>=[\]{}|?])\s*/g, "$1")
    .replace(/[{;]\s*$/, "")
    .trim();
}

function shownLine(text: string): string {
  const trimmed = text.trim().replace(/\s+/g, " ");
  return trimmed.length > SIGNATURE_MAX ? `${trimmed.slice(0, SIGNATURE_MAX - 1)}…` : trimmed;
}

/** Exported declarations on one line of a TypeScript / JavaScript file. */
function tsDecls(text: string): Array<Pick<Decl, "sort" | "name" | "sig">> {
  const fn =
    /^\s*export\s+(?:declare\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*(.*)$/.exec(
      text,
    );
  if (fn) return [{ sort: "function", name: fn[1]!, sig: norm(fn[2]!) }];
  const value = /^\s*export\s+(?:declare\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(.*)$/.exec(
    text,
  );
  if (value) {
    const rest = value[2]!;
    // An arrow function's parameters and a declared type are its signature; a plain value isn't.
    const typed = /^:\s*([^=]+?)\s*(?:=|;|$)/.exec(rest)?.[1] ?? "";
    const arrow =
      /=\s*(?:async\s+)?(?:<[^>]*>\s*)?(\([^)]*\)(?:\s*:\s*[^=]+?)?|[A-Za-z_$][\w$]*)\s*=>/.exec(
        rest,
      )?.[1] ?? "";
    const sort = arrow ? "function" : "value";
    return [{ sort, name: value[1]!, sig: norm([typed, arrow].filter(Boolean).join(" ")) }];
  }
  const cls =
    /^\s*export\s+(?:declare\s+)?(?:abstract\s+)?(class|interface|type|enum|const\s+enum|namespace)\s+([A-Za-z_$][\w$]*)/.exec(
      text,
    );
  if (cls) return [{ sort: cls[1]!.replace(/\s+/g, " "), name: cls[2]!, sig: "" }];
  const list = /^\s*export\s+(?:type\s+)?\{([^}]*)\}/.exec(text);
  if (list) {
    return list[1]!
      .split(",")
      .map((row) => row.trim().replace(/^type\s+/, ""))
      .filter(Boolean)
      .map((row) => {
        const parts = row.split(/\s+as\s+/);
        return { sort: "export", name: (parts[1] ?? parts[0]!).trim(), sig: "" };
      })
      .filter((row) => /^[A-Za-z_$][\w$]*$/.test(row.name) && row.name !== "default");
  }
  const cjs = /^\s*(?:module\.)?exports\.([A-Za-z_$][\w$]*)\s*=/.exec(text);
  if (cjs) return [{ sort: "export", name: cjs[1]!, sig: "" }];
  return [];
}

function pyDecls(text: string): Array<Pick<Decl, "sort" | "name" | "sig">> {
  // Top level only: no indentation. A leading underscore is private by convention.
  const fn = /^(?:async\s+)?def\s+([A-Za-z]\w*)\s*(\(.*?)\s*:?\s*$/.exec(text);
  if (fn) return [{ sort: "function", name: fn[1]!, sig: norm(fn[2]!) }];
  const cls = /^class\s+([A-Za-z]\w*)/.exec(text);
  if (cls) return [{ sort: "class", name: cls[1]!, sig: "" }];
  return [];
}

function goDecls(text: string): Array<Pick<Decl, "sort" | "name" | "sig">> {
  const fn = /^func\s+(\([^)]*\)\s*)?([A-Z]\w*)\s*(.*)$/.exec(text);
  if (fn) {
    // A method keeps its receiver type in the signature, not its receiver name.
    const recv = fn[1] ? norm(fn[1].replace(/^\(\s*\w+\s+/, "(")) : "";
    return [{ sort: "function", name: fn[2]!, sig: norm(`${recv}${fn[3]!}`) }];
  }
  const type = /^type\s+([A-Z]\w*)\s+(\w+)/.exec(text);
  if (type) return [{ sort: "type", name: type[1]!, sig: "" }];
  const value = /^(?:const|var)\s+([A-Z]\w*)\b/.exec(text);
  if (value) return [{ sort: "value", name: value[1]!, sig: "" }];
  return [];
}

function javaDecls(text: string): Array<Pick<Decl, "sort" | "name" | "sig">> {
  const type = /^\s*public\s+(?:\w+\s+)*(class|interface|enum|record)\s+([A-Za-z_]\w*)/.exec(text);
  if (type) return [{ sort: type[1]!, name: type[2]!, sig: "" }];
  const method =
    /^\s*public\s+(?:(?:static|final|abstract|synchronized|default|native)\s+)*(?:<[^>]+>\s+)?([\w<>[\],.? ]+?)\s+([A-Za-z_]\w*)\s*(\(.*)$/.exec(
      text,
    );
  if (method && !/^(?:new|return|else)$/.test(method[1]!.trim())) {
    return [{ sort: "function", name: method[2]!, sig: norm(`${method[1]!} ${method[3]!}`) }];
  }
  return [];
}

function kotlinDecls(text: string): Array<Pick<Decl, "sort" | "name" | "sig">> {
  // Kotlin is public unless it says otherwise.
  if (/^\s*(?:private|internal|protected)\b/.test(text)) return [];
  const fn =
    /^\s*(?:public\s+)?(?:(?:suspend|inline|override|open|operator|infix|tailrec)\s+)*fun\s+(?:<[^>]+>\s+)?(?:[\w.]+\.)?([A-Za-z_]\w*)\s*(\(.*)$/.exec(
      text,
    );
  if (fn) {
    // Parameters and return type, up to the body (`{` or `=`) after the last `)`.
    const sig = /^(\(.*\))(\s*:\s*[^={]+)?/.exec(fn[2]!);
    return [
      { sort: "function", name: fn[1]!, sig: norm(sig ? `${sig[1]}${sig[2] ?? ""}` : fn[2]!) },
    ];
  }
  const type =
    /^\s*(?:public\s+)?(?:(?:data|sealed|abstract|open|enum|annotation|value)\s+)*(class|interface|object)\s+([A-Za-z_]\w*)/.exec(
      text,
    );
  if (type) return [{ sort: type[1]!, name: type[2]!, sig: "" }];
  return [];
}

const HTTP_METHODS = "get|post|put|patch|delete|head|options|all|route";
const SERVER_RECEIVERS =
  "(?:app|api|router|routes?|server|r|e|g|mux|engine|group|fastify|hono|bp|blueprint|v\\d+|\\w*Router|\\w*App|\\w*Routes)";

/** Route strings: Express-style, Flask / FastAPI decorators, Spring, Django, Go handlers. */
function routeNames(text: string): string[] {
  const out: string[] = [];
  // A server's router (`app.get`, `router.post`, gin's `r.GET`) or any decorator (`@app.route`,
  // `@bp.get`); not a client (`http.post('/x')`, `axios.get`), which uses a route.
  const call = new RegExp(
    `(?:@[\\w.]*?|(?:^|[^\\w$.])${SERVER_RECEIVERS})\\.(?:${HTTP_METHODS})\\(\\s*["'\`](\\/[^"'\`\\s]*)["'\`]`,
    "gi",
  );
  for (const m of text.matchAll(call)) out.push(m[1]!);
  for (const m of text.matchAll(
    /@(?:Get|Post|Put|Delete|Patch|Request)Mapping\(\s*(?:(?:value|path)\s*=\s*)?\{?\s*"([^"]+)"/g,
  ))
    out.push(m[1]!);
  for (const m of text.matchAll(/\b(?:re_)?path\(\s*r?["']\^?([\w\-/<>:{}.]+?)\$?["']/g))
    out.push(m[1]!);
  for (const m of text.matchAll(/\bHandle(?:Func)?\(\s*"(?:[A-Z]+\s+)?(\/[^"\s]*)"/g))
    out.push(m[1]!);
  return out.map((row) => (row.startsWith("/") ? row : `/${row}`));
}

/** Event, message, queue and topic names. */
function eventNames(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(
    /\b(?:emit|publish|subscribe|dispatch|produce|enqueue|sendEvent|addListener)\(\s*["'`]([\w.:/-]+)["'`]/g,
  ))
    out.push(m[1]!);
  for (const m of text.matchAll(
    /\b(?:topic|topicName|queue|queueName|exchange|routingKey|eventName|subject)\s*[:=]\s*["'`]([\w.:/-]+)["'`]/g,
  ))
    out.push(m[1]!);
  return out;
}

/** Environment variables the code reads. */
function envKeys(text: string): string[] {
  const out: string[] = [];
  const patterns = [
    /\bprocess\.env\.([A-Za-z_][A-Za-z0-9_]*)/g,
    /\bprocess\.env\[\s*["'`]([A-Za-z_][A-Za-z0-9_]*)["'`]\s*\]/g,
    /\bimport\.meta\.env\.([A-Za-z_][A-Za-z0-9_]*)/g,
    /\bos\.environ(?:\.get)?[[(]\s*["']([A-Za-z_][A-Za-z0-9_]*)["']/g,
    /\bos\.(?:getenv|Getenv|LookupEnv)\(\s*["']([A-Za-z_][A-Za-z0-9_]*)["']/g,
    /\bSystem\.getenv\(\s*"([A-Za-z_][A-Za-z0-9_]*)"/g,
    /\bENV(?:\.fetch\(|\[)\s*["']([A-Za-z_][A-Za-z0-9_]*)["']/g,
  ];
  for (const re of patterns) for (const m of text.matchAll(re)) out.push(m[1]!);
  return out;
}

const PROTO_FIELD =
  /^\s*(?:optional\s+|repeated\s+|required\s+)?(map\s*<[^>]+>|[A-Za-z_][\w.]*)\s+([A-Za-z_]\w*)\s*=\s*(\d+)\s*[;[]/;

/** Declarations on the changed lines of one side of a hunk, with the hunk's context for state. */
function sideDecls(lang: Lang, rows: SideLine[], hunk: number): Decl[] {
  const out: Decl[] = [];
  const add = (row: SideLine, decl: Omit<Decl, "line" | "hunk" | "shown">) => {
    if (row.changed) out.push({ ...decl, line: row.line, hunk, shown: shownLine(row.text) });
  };
  // A YAML / JSON schema's `properties:` block: its keys one level in are fields.
  let propsIndent = -1;
  let fieldIndent = -1;
  for (const row of rows) {
    const text = row.text;
    if (lang === "ts" || lang === "py" || lang === "go" || lang === "java" || lang === "kotlin") {
      const decls =
        lang === "ts"
          ? tsDecls(text)
          : lang === "py"
            ? pyDecls(text)
            : lang === "go"
              ? goDecls(text)
              : lang === "java"
                ? javaDecls(text)
                : kotlinDecls(text);
      for (const decl of decls) add(row, { kind: "symbol", ...decl });
    }
    if (lang !== "proto" && lang !== "graphql" && lang !== "schema") {
      for (const name of routeNames(text))
        add(row, { kind: "route", sort: "route", name, sig: "" });
      for (const name of eventNames(text))
        add(row, { kind: "event", sort: "event", name, sig: "" });
      for (const name of envKeys(text))
        add(row, { kind: "config-key", sort: "env", name, sig: "" });
    }
    if (lang === "proto") {
      const field = PROTO_FIELD.exec(text);
      if (field && !/^\s*(?:rpc|option|reserved|message|enum|service)\b/.test(text)) {
        add(row, {
          kind: "schema-field",
          sort: "field",
          name: field[2]!,
          sig: norm(field[1]!),
          tag: field[3]!,
        });
      }
      const rpc = /^\s*rpc\s+([A-Za-z_]\w*)\s*(\(.*)$/.exec(text);
      if (rpc) add(row, { kind: "symbol", sort: "rpc", name: rpc[1]!, sig: norm(rpc[2]!) });
      const message = /^\s*(message|service|enum)\s+([A-Za-z_]\w*)/.exec(text);
      if (message) add(row, { kind: "symbol", sort: message[1]!, name: message[2]!, sig: "" });
    }
    if (lang === "graphql") {
      const type =
        /^\s*(?:extend\s+)?(type|input|interface|enum|union|scalar)\s+([A-Za-z_]\w*)/.exec(text);
      if (type) {
        add(row, { kind: "symbol", sort: type[1]!, name: type[2]!, sig: "" });
      } else {
        const field = /^\s+([A-Za-z_]\w*)\s*(\([^)]*\))?\s*:\s*([\w![\] ]+)/.exec(text);
        if (field) {
          add(row, {
            kind: "schema-field",
            sort: "field",
            name: field[1]!,
            sig: norm(`${field[2] ?? ""}:${field[3]!}`),
          });
        }
      }
    }
    if (lang === "schema") {
      const indent = /^\s*/.exec(text)![0].length;
      if (/^\s*"?properties"?\s*:\s*\{?\s*$/.test(text)) {
        propsIndent = indent;
        fieldIndent = -1;
        continue;
      }
      // A JSON path key under OpenAPI `paths` is a route.
      const pathKey = /^\s+["']?(\/[\w\-/{}.:]*)["']?\s*:\s*\{?\s*$/.exec(text);
      if (pathKey) add(row, { kind: "route", sort: "route", name: pathKey[1]!, sig: "" });
      if (propsIndent >= 0) {
        if (text.trim() && indent <= propsIndent) {
          propsIndent = -1;
          continue;
        }
        const key = /^\s*"?([A-Za-z_][\w-]*)"?\s*:/.exec(text);
        if (key && text.trim()) {
          if (fieldIndent < 0) fieldIndent = indent;
          if (indent === fieldIndent && !SCHEMA_KEYWORDS.has(key[1]!.toLowerCase())) {
            add(row, { kind: "schema-field", sort: "field", name: key[1]!, sig: "" });
          }
        }
      }
    }
  }
  return out;
}

interface FileSides {
  path: string;
  removed: Decl[];
  added: Decl[];
}

/** Old and new sides of each hunk of a unified diff, with base and head line numbers. */
function hunkSides(patch: string): Array<{ old: SideLine[]; new: SideLine[] }> {
  const out: Array<{ old: SideLine[]; new: SideLine[] }> = [];
  let oldN = 0;
  let newN = 0;
  let current: { old: SideLine[]; new: SideLine[] } | undefined;
  for (const raw of patch.split("\n")) {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (header) {
      oldN = Number(header[1]);
      newN = Number(header[2]);
      current = { old: [], new: [] };
      out.push(current);
      continue;
    }
    if (!current || raw.startsWith("\\")) continue;
    const mark = raw[0];
    const text = raw.slice(1);
    if (mark === "-") {
      current.old.push({ text, line: oldN++, changed: true });
    } else if (mark === "+") {
      current.new.push({ text, line: newN++, changed: true });
    } else {
      current.old.push({ text, line: oldN++, changed: false });
      current.new.push({ text, line: newN++, changed: false });
    }
  }
  return out;
}

function fileSides(file: PullFile): FileSides | undefined {
  if (!file.patch || !slackReviewContractFile(file.path)) return undefined;
  const lang = langOf(file.path);
  const sides = hunkSides(file.patch);
  return {
    path: file.path,
    removed: sides.flatMap((side, i) => sideDecls(lang, side.old, i)),
    added: sides.flatMap((side, i) => sideDecls(lang, side.new, i)),
  };
}

const CHANGE_RANK: Record<SlackReviewContractChange, number> = {
  removed: 0,
  renamed: 1,
  signature: 2,
};
const KIND_RANK: Record<SlackReviewContractKind, number> = {
  symbol: 0,
  route: 0,
  event: 1,
  "schema-field": 1,
  "config-key": 2,
};

/** Characters two names share at the start and at the end. */
function nameLikeness(a: string, b: string): number {
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  )
    suffix++;
  return prefix + suffix;
}

/**
 * Removed names that were renamed: each paired with a new name of the same kind of declaration,
 * in the same hunk (a proto field: with the same field number), most alike first. Names with
 * fewer than 3 characters in common at the ends stay removed, unless the field number pairs them.
 */
function pairRenames(gone: Decl[], fresh: Decl[]): Map<Decl, Decl> {
  const pairs: Array<{ old: Decl; neu: Decl; score: number }> = [];
  for (const old of gone) {
    for (const neu of fresh) {
      if (neu.kind !== old.kind || neu.sort !== old.sort) continue;
      if (old.tag !== undefined) {
        if (neu.tag === old.tag) pairs.push({ old, neu, score: 1_000 });
        continue;
      }
      if (neu.hunk !== old.hunk) continue;
      const score = nameLikeness(old.name, neu.name);
      if (score >= 3) pairs.push({ old, neu, score });
    }
  }
  pairs.sort((a, b) => b.score - a.score);
  const out = new Map<Decl, Decl>();
  const used = new Set<Decl>();
  for (const pair of pairs) {
    if (out.has(pair.old) || used.has(pair.neu)) continue;
    out.set(pair.old, pair.neu);
    used.add(pair.neu);
  }
  return out;
}

const declKey = (decl: Pick<Decl, "kind" | "name">) => `${decl.kind}:${decl.name}`;

/**
 * The contracts a PR changes, most significant first (removed, then renamed, then a changed
 * signature; symbols and routes before events and fields, keys last), at most `max`. Only
 * exported or public names count; a name the PR still declares or reads elsewhere, a new name,
 * a generic name and anything in tests, fixtures, generated or vendored files are left out.
 */
export function slackReviewContracts(
  files: PullFile[],
  opts: { max?: number } = {},
): SlackReviewContract[] {
  const sides = files.map(fileSides).filter((row): row is FileSides => Boolean(row));
  // Names the PR still declares (or reads) anywhere: moved, not removed.
  const addedAnywhere = new Set(sides.flatMap((side) => side.added.map(declKey)));
  const out: SlackReviewContract[] = [];
  const order = new Map<SlackReviewContract, number>();
  const push = (row: SlackReviewContract) => {
    out.push(row);
    order.set(row, out.length);
  };
  for (const side of sides) {
    const removedNames = new Set(side.removed.map(declKey));
    const addedByKey = new Map<string, Decl>();
    for (const decl of side.added) {
      if (!addedByKey.has(declKey(decl))) addedByKey.set(declKey(decl), decl);
    }
    // New names in this file that nothing removed here explains: rename candidates.
    const fresh = side.added.filter(
      (decl) =>
        !removedNames.has(declKey(decl)) &&
        !slackReviewGenericName(decl.kind, decl.name) &&
        SAFE_NAME.test(decl.name),
    );
    const gone: Decl[] = [];
    const seen = new Set<string>();
    for (const old of side.removed) {
      const key = declKey(old);
      if (seen.has(key)) continue;
      seen.add(key);
      if (!SAFE_NAME.test(old.name) || slackReviewGenericName(old.kind, old.name)) continue;
      const kept = addedByKey.get(key);
      if (kept) {
        // Same kind of declaration with a new signature. A function kept as an alias (`export
        // const old = renamed`) is compatible.
        const typed = old.kind === "symbol" || old.kind === "schema-field";
        if (typed && kept.sort === old.sort && kept.sig !== old.sig) {
          push({
            kind: old.kind,
            name: old.name,
            path: side.path,
            line: kept.line,
            change: "signature",
            signature: kept.shown,
          });
        }
        continue;
      }
      if (!addedAnywhere.has(key)) gone.push(old);
    }
    const partners = pairRenames(gone, fresh);
    for (const old of gone) {
      const partner = partners.get(old);
      push(
        partner
          ? {
              kind: old.kind,
              name: partner.name,
              oldName: old.name,
              path: side.path,
              line: partner.line,
              change: "renamed",
            }
          : { kind: old.kind, name: old.name, path: side.path, line: old.line, change: "removed" },
      );
    }
  }
  const unique = new Map<string, SlackReviewContract>();
  for (const row of out.sort(
    (a, b) =>
      CHANGE_RANK[a.change] - CHANGE_RANK[b.change] ||
      KIND_RANK[a.kind] - KIND_RANK[b.kind] ||
      order.get(a)! - order.get(b)!,
  )) {
    const key = `${row.kind}:${slackReviewContractSearchName(row)}`;
    if (!unique.has(key)) unique.set(key, row);
  }
  return [...unique.values()].slice(0, Math.max(0, opts.max ?? 15));
}

// ---------------------------------------------------------------------------------------------
// Grep patterns

/** Escape for both POSIX ERE (`git grep -E`) and a JavaScript RegExp. */
function escapeEre(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Characters that continue an identifier; the pattern's word boundaries are their absence. */
const WORD = "A-Za-z0-9_$";

/**
 * A `git grep -E` pattern (also a valid JavaScript RegExp) for uses of the contract's old name.
 * Identifiers, events, fields and keys match as whole words, with boundaries spelled out rather
 * than `\b`, which not every git regex engine has. A route matches with its parameters (`:id`,
 * `{id}`, `<int:id>`) as any one path segment, behind any mount prefix, with an optional trailing
 * slash.
 */
export function slackReviewContractPattern(contract: SlackReviewContract): string {
  const name = slackReviewContractSearchName(contract);
  if (contract.kind === "route") {
    const segments = name
      .replace(/^\/+|\/+$/g, "")
      .split("/")
      .map((segment) =>
        /^(?::\w+\??|\{[^}]*\}|<[^>]*>|\*)$/.test(segment) ? "[^/\"'` ?#]+" : escapeEre(segment),
      );
    return `/${segments.join("/")}/?([^A-Za-z0-9_/-]|$)`;
  }
  return `(^|[^${WORD}])${escapeEre(name)}([^${WORD}]|$)`;
}

// ---------------------------------------------------------------------------------------------
// The section

const KIND_LABEL: Record<SlackReviewContractKind, string> = {
  symbol: "",
  route: "route ",
  event: "event ",
  "schema-field": "field ",
  "config-key": "env key ",
};

function contractHeading(contract: SlackReviewContract): string {
  const where = `${contract.path}:${contract.line}`;
  const label = KIND_LABEL[contract.kind];
  if (contract.change === "renamed") {
    return `${label}\`${contract.oldName}\` → \`${contract.name}\` (renamed in ${where})`;
  }
  if (contract.change === "signature") {
    return `${label}\`${contract.name}\` (signature changed in ${where}; now \`${contract.signature ?? ""}\`)`;
  }
  return `${label}\`${contract.name}\` (removed in ${where})`;
}

function hitText(text: string): string {
  const trimmed = text.trim().replace(/\s+/g, " ").replace(/`/g, "'");
  return trimmed.length > HIT_TEXT_MAX ? `${trimmed.slice(0, HIT_TEXT_MAX - 1)}…` : trimmed;
}

/**
 * The "Uses in other repos" section: hits grouped by contract (in contract order), then by repo,
 * at most `maxHits` and `maxChars`, fenced as untrusted data (it quotes other repos' code). Empty
 * with no hits.
 */
export function buildSlackReviewCrossRepo(
  hits: SlackReviewCrossRepoHit[],
  opts: {
    contracts: SlackReviewContract[];
    /** `owner/repo` of every repo searched, with or without hits. */
    reposSearched: string[];
    maxHits?: number;
    maxChars?: number;
  },
): string {
  const maxHits = Math.max(1, opts.maxHits ?? 30);
  const maxChars = opts.maxChars ?? SLACK_REVIEW_CROSS_REPO_MAX_CHARS;
  const valid = hits.filter((hit) => opts.contracts[hit.contract]);
  if (!valid.length) return "";
  const lines: string[] = [];
  let used = 0;
  let shown = 0;
  const byContract = new Map<number, SlackReviewCrossRepoHit[]>();
  for (const hit of valid) {
    const rows = byContract.get(hit.contract) ?? [];
    rows.push(hit);
    byContract.set(hit.contract, rows);
  }
  outer: for (const index of [...byContract.keys()].sort((a, b) => a - b)) {
    const rows = byContract.get(index)!;
    const heading = contractHeading(opts.contracts[index]!);
    if (used + heading.length + 1 > maxChars) break;
    lines.push(heading);
    used += heading.length + 1;
    const repos = [...new Set(rows.map((row) => row.repo))];
    for (const repo of repos) {
      for (const hit of rows.filter((row) => row.repo === repo)) {
        if (shown >= maxHits) break outer;
        const row = `- ${repo}:${hit.path}:${hit.line} \`${hitText(hit.text)}\``;
        if (used + row.length + 1 > maxChars) break outer;
        lines.push(row);
        used += row.length + 1;
        shown++;
      }
    }
  }
  const left = valid.length - shown;
  if (left > 0) lines.push(`… ${left} more use${left === 1 ? "" : "s"} not shown`);
  const repoCount = opts.reposSearched.length;
  return [
    `Uses in other repos: the PR changes names other code can depend on, and ${repoCount === 1 ? "another linked repo uses" : `the other linked repos (${repoCount} searched, default branch) use`} them. A use that breaks after this change (a removed or renamed name, a call that no longer fits the new signature, a route, event, field or key that no longer exists) is a finding, usually major: put it in the summary body as \`owner/repo:path:line\`, because inline comments can only go on this PR's diff. A use that still works, a same-named but unrelated thing, or a contract the PR keeps compatible (a deprecated alias, a re-export, an optional parameter) is not a finding.`,
    wrapUntrusted({
      kind: "tool-output",
      source: "other-repos",
      text: lines.join("\n"),
      maxBytes: maxChars + 400,
    }),
  ].join("\n");
}

/** The usage-line note: `checked 3 other repos (6 uses)`. Empty when nothing was searched. */
export function slackReviewCrossRepoUsage(reposSearched: number, uses: number): string {
  if (!reposSearched) return "";
  return `checked ${reposSearched} other repo${reposSearched === 1 ? "" : "s"} (${uses ? `${uses} use${uses === 1 ? "" : "s"}` : "no uses"})`;
}
