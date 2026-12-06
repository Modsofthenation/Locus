/**
 * A small language server over stdio for the Slack reviewer (`languageServers`): the TypeScript
 * language service over a review clone, answering `workspace/symbol`, `textDocument/references`
 * and `textDocument/diagnostic`. Plain JavaScript so it runs as its own process with `node`,
 * inside the reviewer's sandbox, with no build step.
 *
 * Usage: node reviewTsServer.mjs <absolute path to typescript.js>
 *
 * It never runs code from the repo: the language service API loads no tsconfig plugins, and
 * every file read goes through `allowed()`, which only admits paths inside the clone (not its
 * `.git`) and TypeScript's own lib folder. Only `compilerOptions` (with `extends` inside the
 * clone) are taken from the repo's tsconfig; plugins, type roots and emit settings are dropped.
 */
import { createRequire } from "node:module";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const tsPath = process.argv[2];
if (!tsPath) {
  process.stderr.write("usage: reviewTsServer.mjs <typescript.js>\n");
  process.exit(2);
}
const ts = createRequire(import.meta.url)(tsPath);
const libDir = dirname(tsPath);

const FILES_MAX = 4_000;
const FILE_BYTES_MAX = 1024 * 1024;
const SERVICES_MAX = 4;
const SKIP_DIRS = new Set([
  "node_modules",
  "vendor",
  "third_party",
  "third-party",
  "dist",
  "build",
  "out",
  "target",
  "coverage",
  "__pycache__",
]);
const TS_EXT = new Set([".ts", ".tsx", ".mts", ".cts"]);
const JS_EXT = new Set([".js", ".jsx", ".mjs", ".cjs"]);

let root = "";
/** Changed files the client names in `initializationOptions.files` (relative). */
let changedFiles = [];
const textCache = new Map();

function inside(abs, dir) {
  return abs === dir || abs.startsWith(dir + sep);
}

function allowed(path) {
  if (!root) return false;
  const abs = resolve(root, path);
  if (inside(abs, libDir)) return true;
  if (!inside(abs, root)) return false;
  return !relative(root, abs).split(sep).includes(".git");
}

function readText(path) {
  const abs = resolve(root, path);
  if (!allowed(abs)) return undefined;
  if (textCache.has(abs)) return textCache.get(abs);
  let text;
  try {
    const info = statSync(abs);
    text = info.isFile() && info.size <= FILE_BYTES_MAX ? readFileSync(abs, "utf8") : undefined;
  } catch {
    text = undefined;
  }
  textCache.set(abs, text);
  return text;
}

function fileExists(path) {
  if (!allowed(path)) return false;
  try {
    return statSync(resolve(root, path)).isFile();
  } catch {
    return false;
  }
}

function directoryExists(path) {
  if (!allowed(path)) return false;
  try {
    return statSync(resolve(root, path)).isDirectory();
  } catch {
    return false;
  }
}

function getDirectories(path) {
  if (!directoryExists(path)) return [];
  try {
    return readdirSync(resolve(root, path), { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name !== ".git")
      .map((entry) => entry.name);
  } catch {
    return [];
  }
}

/** The clone's TS / JS files, TypeScript first, at most FILES_MAX. */
function listSourceFiles() {
  const tsFiles = [];
  const jsFiles = [];
  const walk = (dir) => {
    if (tsFiles.length >= FILES_MAX) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".") || SKIP_DIRS.has(entry.name)) continue;
      const abs = join(dir, entry.name);
      if (entry.isDirectory()) walk(abs);
      else if (entry.isFile()) {
        const ext = extname(entry.name).toLowerCase();
        if (TS_EXT.has(ext)) tsFiles.push(abs);
        else if (JS_EXT.has(ext) && !entry.name.endsWith(".min.js")) jsFiles.push(abs);
      }
    }
  };
  walk(root);
  return [...tsFiles, ...jsFiles].slice(0, FILES_MAX);
}

const confinedSys = {
  useCaseSensitiveFileNames: true,
  readFile: (path) => readText(path),
  fileExists,
  readDirectory: (path, extensions, excludes, includes, depth) =>
    allowed(path)
      ? ts.sys.readDirectory(path, extensions, excludes, includes, depth).filter(allowed)
      : [],
  directoryExists,
  getDirectories,
  getCurrentDirectory: () => root,
};

/** Nearest folder at or above `dir` (inside the clone) with a tsconfig.json or jsconfig.json. */
function configDirFor(dir) {
  let current = resolve(dir);
  while (inside(current, root)) {
    if (fileExists(join(current, "tsconfig.json")) || fileExists(join(current, "jsconfig.json"))) {
      return current;
    }
    if (current === root) break;
    current = dirname(current);
  }
  return root;
}

/** Compiler options from the folder's tsconfig, made safe and quiet. */
function optionsFor(configDir) {
  let options = {};
  const name = fileExists(join(configDir, "tsconfig.json")) ? "tsconfig.json" : "jsconfig.json";
  const configPath = join(configDir, name);
  const text = readText(configPath);
  if (text !== undefined) {
    const parsed = ts.parseConfigFileTextToJson(configPath, text);
    if (parsed.config && typeof parsed.config === "object") {
      const content = ts.parseJsonConfigFileContent(
        {
          compilerOptions: parsed.config.compilerOptions ?? {},
          extends: parsed.config.extends,
          files: [],
        },
        confinedSys,
        configDir,
        undefined,
        configPath,
      );
      options = content.options ?? {};
    }
  }
  const safe = {
    ...options,
    noEmit: true,
    allowJs: true,
    checkJs: false,
    skipLibCheck: true,
    types: [],
    typeRoots: [],
    composite: false,
    incremental: false,
    declaration: false,
    declarationMap: false,
    sourceMap: false,
    allowNonTsExtensions: true,
  };
  delete safe.plugins;
  delete safe.tsBuildInfoFile;
  delete safe.outDir;
  delete safe.outFile;
  delete safe.rootDir;
  if (safe.target === undefined) safe.target = ts.ScriptTarget.ES2022;
  if (safe.module === undefined) safe.module = ts.ModuleKind.ESNext;
  if (safe.moduleResolution === undefined) safe.moduleResolution = ts.ModuleResolutionKind.Bundler;
  if (safe.jsx === undefined) safe.jsx = ts.JsxEmit.ReactJSX;
  const defaultLib = join(libDir, ts.getDefaultLibFileName(safe));
  if (!fileExists(defaultLib)) safe.noLib = true;
  return safe;
}

let allFiles;
const services = new Map();

function sourceFiles() {
  if (!allFiles) {
    const changed = changedFiles
      .map((rel) => resolve(root, rel))
      .filter((abs) => allowed(abs) && fileExists(abs));
    allFiles = [...new Set([...changed, ...listSourceFiles()])].slice(
      0,
      FILES_MAX + changed.length,
    );
  }
  return allFiles;
}

function serviceFor(configDir) {
  const hit = services.get(configDir);
  if (hit) return hit;
  if (services.size >= SERVICES_MAX) {
    const [oldest] = services.keys();
    services.get(oldest)?.dispose();
    services.delete(oldest);
  }
  const options = optionsFor(configDir);
  const host = {
    getScriptFileNames: () => sourceFiles(),
    getScriptVersion: () => "1",
    getScriptSnapshot: (fileName) => {
      const text = readText(fileName);
      return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
    },
    getCurrentDirectory: () => configDir,
    getCompilationSettings: () => options,
    getDefaultLibFileName: (opts) => join(libDir, ts.getDefaultLibFileName(opts)),
    fileExists,
    readFile: (path) => readText(path),
    readDirectory: confinedSys.readDirectory,
    directoryExists,
    getDirectories,
    realpath: (path) => path,
    useCaseSensitiveFileNames: () => true,
  };
  const service = ts.createLanguageService(host, ts.createDocumentRegistry());
  services.set(configDir, service);
  return service;
}

const rootService = () => serviceFor(configDirFor(root));
const fileService = (abs) => serviceFor(configDirFor(dirname(abs)));

function uriToPath(uri) {
  const abs = fileURLToPath(uri);
  if (!allowed(abs)) throw new Error("path outside the checkout");
  return abs;
}

function rangeOf(service, fileName, start, length) {
  const source = service.getProgram()?.getSourceFile(fileName);
  if (!source) return undefined;
  const a = source.getLineAndCharacterOfPosition(start);
  const b = source.getLineAndCharacterOfPosition(start + length);
  return { start: a, end: b };
}

const KIND = {
  module: 2,
  class: 5,
  "local class": 5,
  method: 6,
  constructor: 9,
  property: 7,
  getter: 7,
  setter: 7,
  enum: 10,
  interface: 11,
  function: 12,
  "local function": 12,
  var: 13,
  let: 13,
  "local var": 13,
  const: 14,
  "enum member": 22,
  type: 26,
  alias: 26,
};

function workspaceSymbol(params) {
  const query = String(params?.query ?? "");
  if (!query) return [];
  const service = rootService();
  const items = service.getNavigateToItems(query, 200, undefined, true);
  const out = [];
  for (const item of items) {
    if (item.name !== query || !allowed(item.fileName) || inside(resolve(item.fileName), libDir))
      continue;
    const range = rangeOf(service, item.fileName, item.textSpan.start, item.textSpan.length);
    if (!range) continue;
    out.push({
      name: item.name,
      kind: KIND[item.kind] ?? 13,
      location: { uri: pathToFileURL(item.fileName).href, range },
      ...(item.containerName ? { containerName: item.containerName } : {}),
    });
  }
  return out;
}

function references(params) {
  const abs = uriToPath(params.textDocument.uri);
  const service = rootService();
  const source = service.getProgram()?.getSourceFile(abs);
  if (!source) return [];
  const pos = source.getPositionOfLineAndCharacter(params.position.line, params.position.character);
  const groups = service.findReferences(abs, pos) ?? [];
  const out = [];
  for (const group of groups) {
    for (const ref of group.references) {
      if (!allowed(ref.fileName) || inside(resolve(ref.fileName), libDir)) continue;
      const range = rangeOf(service, ref.fileName, ref.textSpan.start, ref.textSpan.length);
      if (range) out.push({ uri: pathToFileURL(ref.fileName).href, range });
    }
  }
  return out;
}

function diagnostic(params) {
  const abs = uriToPath(params.textDocument.uri);
  if (!sourceFiles().includes(abs)) allFiles.push(abs);
  const service = fileService(abs);
  const diags = [...service.getSyntacticDiagnostics(abs), ...service.getSemanticDiagnostics(abs)];
  const items = [];
  for (const diag of diags) {
    if (diag.start === undefined) continue;
    const range = rangeOf(service, abs, diag.start, diag.length ?? 0);
    if (!range) continue;
    items.push({
      range,
      severity: diag.category === 1 ? 1 : diag.category === 0 ? 2 : 3,
      code: `TS${diag.code}`,
      source: "typescript",
      message: ts.flattenDiagnosticMessageText(diag.messageText, "\n"),
    });
  }
  return { kind: "full", items };
}

function handle(method, params) {
  switch (method) {
    case "initialize": {
      root = resolve(fileURLToPath(params.rootUri));
      const files = params?.initializationOptions?.files;
      changedFiles = Array.isArray(files) ? files.filter((row) => typeof row === "string") : [];
      return {
        capabilities: {
          workspaceSymbolProvider: true,
          referencesProvider: true,
          diagnosticProvider: { interFileDependencies: true, workspaceDiagnostics: false },
        },
        serverInfo: { name: "locus-review-typescript", version: ts.version },
      };
    }
    case "shutdown":
      return null;
    case "workspace/symbol":
      return workspaceSymbol(params);
    case "textDocument/references":
      return references(params);
    case "textDocument/diagnostic":
      return diagnostic(params);
    default:
      throw Object.assign(new Error(`unsupported method ${method}`), { code: -32601 });
  }
}

function send(payload) {
  const json = JSON.stringify(payload);
  process.stdout.write(`Content-Length: ${Buffer.byteLength(json)}\r\n\r\n${json}`);
}

let buf = Buffer.alloc(0);
process.stdin.on("data", (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  for (;;) {
    const headerEnd = buf.indexOf("\r\n\r\n");
    if (headerEnd < 0) return;
    const match = /Content-Length:\s*(\d+)/i.exec(buf.subarray(0, headerEnd).toString("utf8"));
    if (!match) {
      buf = buf.subarray(headerEnd + 4);
      continue;
    }
    const start = headerEnd + 4;
    const length = Number(match[1]);
    if (buf.length < start + length) return;
    let msg;
    try {
      msg = JSON.parse(buf.subarray(start, start + length).toString("utf8"));
    } catch {
      msg = undefined;
    }
    buf = buf.subarray(start + length);
    if (!msg || typeof msg.method !== "string") continue;
    if (msg.method === "exit") process.exit(0);
    if (msg.id === undefined) continue;
    try {
      send({ jsonrpc: "2.0", id: msg.id, result: handle(msg.method, msg.params) });
    } catch (err) {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        error: { code: err?.code ?? -32603, message: String(err?.message ?? err).slice(0, 500) },
      });
    }
  }
});
process.stdin.on("end", () => process.exit(0));
