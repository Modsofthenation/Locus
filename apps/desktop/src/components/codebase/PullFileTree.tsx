import { useDeferredValue, useEffect, useMemo, useState, type ReactNode } from "react";
import { fileDiffStats, type PatchFile } from "@locus/shared";
import { SearchField } from "@/components/layout/SearchField";
import {
  buildWorkspaceTree,
  countWorkspaceTreeNodes,
  filterWorkspaceTree,
  WORKSPACE_FILTER_MAX_NODES,
  type WorkspaceTreeNode,
} from "@/lib/workspaceTree";

export function fileDelta(file: PatchFile): string {
  if (!file.hunks.length) return file.kind === "delete" ? "deleted" : "stub";
  const stats = fileDiffStats(file);
  const parts = [];
  if (stats.additions) parts.push(`+${stats.additions}`);
  if (stats.deletions) parts.push(`−${stats.deletions}`);
  return parts.join(" ") || "stub";
}

export function deltaTone(delta: string): "hint" | "add" | "del" {
  if (delta === "stub" || delta === "deleted") return "hint";
  if (delta.startsWith("+")) return "add";
  return "del";
}

/** The changed files as a tree beside the diff. */
export function PrFileExplorer({
  files,
  focusPath,
  onSelect,
  diff,
}: {
  files: PatchFile[];
  focusPath?: string | null;
  onSelect: (path: string) => void;
  diff: { additions: number; deletions: number };
}) {
  const [filter, setFilter] = useState("");
  const deferredFilter = useDeferredValue(filter);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [activePath, setActivePath] = useState(focusPath ?? "");
  const filesByPath = useMemo(() => new Map(files.map((file) => [file.path, file])), [files]);
  const builtTree = useMemo(
    () =>
      buildWorkspaceTree(
        files.map((file) => ({
          name: file.path.split("/").pop() ?? file.path,
          path: file.path,
          type: "file" as const,
        })),
      ),
    [files],
  );
  const tree = useMemo(
    () => filterWorkspaceTree(builtTree, deferredFilter),
    [builtTree, deferredFilter],
  );
  const filtering = deferredFilter.trim().length > 0;
  const truncated = filtering && countWorkspaceTreeNodes(tree) >= WORKSPACE_FILTER_MAX_NODES;

  useEffect(() => {
    if (!focusPath) return;
    setActivePath(focusPath);
    setCollapsed((current) => {
      const next = new Set(current);
      const parts = focusPath.split("/").filter(Boolean);
      for (let i = 1; i < parts.length; i++) next.delete(parts.slice(0, i).join("/"));
      return next;
    });
  }, [focusPath]);

  function toggleDir(path: string) {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }

  function renderNode(node: WorkspaceTreeNode, depth: number): ReactNode {
    const pad = { paddingLeft: 10 + depth * 12 };
    if (node.type === "dir") {
      const open = filtering || !collapsed.has(node.path);
      return (
        <li key={node.path}>
          <button
            type="button"
            className="workspace-tree-row dir"
            style={pad}
            aria-expanded={open}
            onClick={() => {
              if (!filtering) toggleDir(node.path);
            }}
          >
            <span className="workspace-tree-dot" />
            {node.name}/
          </button>
          {open ? <ul>{node.children.map((child) => renderNode(child, depth + 1))}</ul> : null}
        </li>
      );
    }
    const file = filesByPath.get(node.path);
    const delta = file ? fileDelta(file) : "";
    return (
      <li key={node.path}>
        <button
          type="button"
          data-path={node.path}
          title={node.path}
          className={`workspace-tree-row ${activePath === node.path ? "on" : ""}`}
          style={pad}
          onClick={() => {
            setActivePath(node.path);
            onSelect(node.path);
          }}
        >
          {file ? <span className={`patch-kind ${file.kind}`}>{file.kind[0]}</span> : null}
          <span className="patch-path">{node.name}</span>
          {delta ? <span className={deltaTone(delta)}>{delta}</span> : null}
        </button>
      </li>
    );
  }

  return (
    <aside className="pr-file-nav" aria-label="Changed files">
      <div className="workspace-tree-head">
        <strong>EXPLORER</strong>
      </div>
      <SearchField
        className="workspace-filter"
        wrapClassName="workspace-filter-wrap"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        placeholder="Filter files..."
        aria-label="Filter files"
      />
      <div className="workspace-tree-scroll">
        {files.length === 0 ? (
          <p className="hint">No files.</p>
        ) : tree.length === 0 ? (
          <p className="hint">No matching files.</p>
        ) : (
          <>
            <ul>{tree.map((node) => renderNode(node, 0))}</ul>
            {truncated ? (
              <p className="hint">
                Showing first {WORKSPACE_FILTER_MAX_NODES} matches. Type more to narrow.
              </p>
            ) : null}
          </>
        )}
      </div>
      <div className="workspace-tree-foot">
        <span>
          {files.length} file{files.length === 1 ? "" : "s"}
        </span>
        <span>
          <span className="add">+{diff.additions}</span>{" "}
          <span className="del">−{diff.deletions}</span>
        </span>
      </div>
    </aside>
  );
}
