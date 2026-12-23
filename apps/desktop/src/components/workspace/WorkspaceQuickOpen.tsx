import { useEffect, useRef, useState } from "react";
import { api, type WorkspaceIndexHit } from "@/lib/api";
import { useDialogFocus } from "@/lib/useDialogFocus";

export const WORKSPACE_GOTO_EVENT = "locus:workspace-goto";
export const WORKSPACE_GOTO_SYMBOL_EVENT = "locus:workspace-goto-symbol";
export const WORKSPACE_SEARCH_EVENT = "locus:workspace-search";
export const WORKSPACE_REINDEX_EVENT = "locus:workspace-reindex";
export const WORKSPACE_FORMAT_EVENT = "locus:workspace-format";
export const WORKSPACE_GIT_EVENT = "locus:workspace-git";
export const WORKSPACE_SPLIT_EVENT = "locus:workspace-split";

export function requestWorkspaceGoto(): void {
  window.dispatchEvent(new Event(WORKSPACE_GOTO_EVENT));
}

export function requestWorkspaceGotoSymbol(): void {
  window.dispatchEvent(new Event(WORKSPACE_GOTO_SYMBOL_EVENT));
}

export function requestWorkspaceSearch(): void {
  window.dispatchEvent(new Event(WORKSPACE_SEARCH_EVENT));
}

export function requestWorkspaceReindex(): void {
  window.dispatchEvent(new Event(WORKSPACE_REINDEX_EVENT));
}

export function requestWorkspaceFormat(): void {
  window.dispatchEvent(new Event(WORKSPACE_FORMAT_EVENT));
}

export function requestWorkspaceGit(): void {
  window.dispatchEvent(new Event(WORKSPACE_GIT_EVENT));
}

export function requestWorkspaceSplit(): void {
  window.dispatchEvent(new Event(WORKSPACE_SPLIT_EVENT));
}

function useVisibleSelection(index: number) {
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" });
  }, [index]);
  return list;
}

function mergeWorkspaceHits(
  files: WorkspaceIndexHit[],
  symbols: WorkspaceIndexHit[],
  mode: "file" | "symbol",
): WorkspaceIndexHit[] {
  const extra = symbols.filter(
    (hit) =>
      !files.some(
        (row) => row.kind === "symbol" && row.path === hit.path && row.symbol === hit.symbol,
      ),
  );
  const fromIndex = mode === "symbol" ? files.filter((hit) => hit.kind === "symbol") : files;
  return [...extra, ...fromIndex].sort((a, b) => b.score - a.score).slice(0, 40);
}

export function WorkspaceQuickOpen({
  sessionId,
  open,
  mode = "file",
  onClose,
  onOpen,
}: {
  sessionId: string;
  open: boolean;
  mode?: "file" | "symbol";
  onClose: () => void;
  onOpen: (path: string, line?: number) => void;
}) {
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<WorkspaceIndexHit[]>([]);
  const [index, setIndex] = useState(0);
  const [fileCount, setFileCount] = useState<number | null>(null);
  const list = useVisibleSelection(index);
  const input = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogFocus(open, onClose, dialogRef);
  const seq = useRef(0);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const location = mode === "file" ? /^(.+):([1-9]\d{0,8})$/.exec(query.trim()) : null;
  const needle = location?.[1]?.trim() ?? query.trim();
  const filesOnly = Boolean(location);
  const line = location ? Number(location[2]) : undefined;
  const filesRef = useRef<WorkspaceIndexHit[]>([]);
  const symbolsRef = useRef<WorkspaceIndexHit[]>([]);

  useEffect(() => {
    if (!open) {
      setQuery("");
      setItems([]);
      setIndex(0);
      return;
    }
    queueMicrotask(() => input.current?.focus());
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const token = (seq.current += 1);
    filesRef.current = [];
    symbolsRef.current = [];
    setIndex(0);
    setItems([]);
    setLoading(true);
    setFailed(false);
    const wait = needle ? 80 : 0;
    const timer = window.setTimeout(() => {
      void api
        .workspaceSearch(sessionId, needle, 40)
        .then((search) => {
          if (token !== seq.current) return;
          setLoading(false);
          const files = (search.items ?? []).filter((hit) => !filesOnly || hit.kind === "file");
          filesRef.current = files;
          setItems(mergeWorkspaceHits(files, symbolsRef.current, mode));
          setFileCount(search.fileCount);
          setIndex(0);
        })
        .catch(() => {
          if (token !== seq.current) return;
          setLoading(false);
          setFailed(true);
          filesRef.current = [];
          setItems(mergeWorkspaceHits([], symbolsRef.current, mode));
        });
      if (filesOnly || !needle || typeof api.workspaceSymbols !== "function") return;
      void api
        .workspaceSymbols(sessionId, needle, 24)
        .then((symbols) => {
          if (token !== seq.current) return;
          symbolsRef.current = (symbols.items ?? []) as WorkspaceIndexHit[];
          setItems(mergeWorkspaceHits(filesRef.current, symbolsRef.current, mode));
        })
        .catch(() => undefined);
    }, wait);
    return () => {
      seq.current += 1;
      window.clearTimeout(timer);
    };
  }, [open, needle, sessionId, mode, filesOnly]);

  if (!open) return null;

  const active = items[index];

  function pick(hit: WorkspaceIndexHit) {
    if (hit.kind === "symbol") {
      if (hit.line) {
        onOpen(hit.path, hit.line);
        onClose();
        return;
      }
      if (hit.symbol && typeof api.workspaceOutline === "function") {
        void api
          .workspaceOutline(sessionId, { path: hit.path })
          .then((res) => {
            const line = res.items?.find((item) => item.name === hit.symbol)?.line;
            onOpen(hit.path, line);
          })
          .catch(() => onOpen(hit.path));
        onClose();
        return;
      }
    }
    if (line !== undefined) onOpen(hit.path, line);
    else onOpen(hit.path);
    onClose();
  }

  return (
    <div
      className="workspace-quick-open-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="workspace-quick-open"
        role="dialog"
        aria-modal="true"
        aria-label={mode === "symbol" ? "Go to symbol" : "Go to file"}
        ref={dialogRef}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onClose();
            return;
          }
          if (event.key === "ArrowDown") {
            event.preventDefault();
            setIndex((current) => (items.length ? (current + 1) % items.length : 0));
            return;
          }
          if (event.key === "ArrowUp") {
            event.preventDefault();
            setIndex((current) => (items.length ? (current - 1 + items.length) % items.length : 0));
            return;
          }
          if (event.key === "Enter" && active) {
            event.preventDefault();
            pick(active);
          }
        }}
      >
        <input
          ref={input}
          className="workspace-quick-open-input"
          value={query}
          placeholder={mode === "symbol" ? "Go to symbol" : "Go to file or symbol"}
          aria-label={mode === "symbol" ? "Go to symbol" : "Go to file or symbol"}
          onChange={(event) => setQuery(event.target.value)}
        />
        <ul ref={list} className="workspace-quick-open-list" role="listbox">
          {items.length === 0 ? (
            <li className="workspace-quick-open-empty">
              {loading
                ? "Searching…"
                : failed
                  ? "Workspace index unavailable"
                  : query.trim()
                    ? "No matching files or symbols"
                    : mode === "symbol"
                      ? "Type a symbol name"
                      : "Type to search the workspace index"}
            </li>
          ) : (
            items.map((hit, i) => (
              <li key={`${hit.kind}:${hit.path}:${hit.symbol ?? ""}`}>
                <button
                  type="button"
                  role="option"
                  aria-selected={i === index}
                  className={`workspace-quick-open-item ${i === index ? "on" : ""}`}
                  onMouseEnter={() => setIndex(i)}
                  onClick={() => pick(hit)}
                >
                  <span className="workspace-quick-open-kind">
                    {hit.kind === "symbol" ? "fn" : "file"}
                  </span>
                  <span className="workspace-quick-open-label">
                    {hit.kind === "symbol" ? hit.symbol : hit.path.split("/").pop()}
                  </span>
                  <span className="workspace-quick-open-path" title={hit.path}>
                    {hit.path}
                  </span>
                </button>
              </li>
            ))
          )}
        </ul>
        <div className="workspace-quick-open-hint">
          {fileCount != null
            ? `${fileCount} indexed files`
            : failed
              ? "Index unavailable"
              : "Indexing…"}
          {mode === "file" && " · file:line"} · Enter to open
        </div>
      </div>
    </div>
  );
}
