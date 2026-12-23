import { useEffect, useRef, useState } from "react";
import { api, type WorkspaceGrepHit } from "@/lib/api";
import { FindToggles } from "./FindToggles";
import { findMatches, type FindOptions } from "@/lib/editorEdit";

const SEARCH_LIMIT = 200;

type Preview = { items: WorkspaceGrepHit[]; lines: number; files: number };

function plural(count: number, one: string): string {
  return `${count.toLocaleString()} ${one}${count === 1 ? "" : "s"}`;
}

/** Search and replace across the workspace. Stays mounted, so results survive opening a file. */
export function WorkspaceSearchPanel({
  sessionId,
  seed,
  focusKey,
  visible,
  onOpen,
}: {
  sessionId: string;
  /** Text to start from, such as the editor selection. */
  seed?: string;
  /** Changes each time the user asks for search, to move focus back to the query. */
  focusKey: number;
  visible: boolean;
  onOpen: (path: string, line: number) => void;
}) {
  const [query, setQuery] = useState(seed ?? "");
  const [replace, setReplace] = useState("");
  const [glob, setGlob] = useState("");
  const [exclude, setExclude] = useState("");
  const [options, setOptions] = useState<FindOptions>({});
  const [items, setItems] = useState<WorkspaceGrepHit[]>([]);
  const [index, setIndex] = useState(0);
  const [truncated, setTruncated] = useState(false);
  const [pending, setPending] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [done, setDone] = useState<{ text: string; undoId?: string } | null>(null);
  const [stamp, setStamp] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const seq = useRef(0);

  const needle = query.trim();
  const grepOptions = {
    glob: glob.trim() || undefined,
    exclude: exclude.trim() || undefined,
    regex: Boolean(options.regex),
    caseSensitive: Boolean(options.caseSensitive),
    wholeWord: Boolean(options.wholeWord),
  };
  const searchKey = JSON.stringify([needle, grepOptions]);

  useEffect(() => {
    if (!focusKey) return;
    if (seed) setQuery(seed);
    queueMicrotask(() => {
      input.current?.focus();
      input.current?.select();
    });
    // The seed belongs to the request that bumped focusKey.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusKey]);

  // A new search makes an open preview or an undo offer refer to something else.
  useEffect(() => {
    setPreview(null);
    setDone(null);
  }, [searchKey, replace]);

  useEffect(() => {
    const token = (seq.current += 1);
    setError(null);
    if (needle.length < 2) {
      setItems([]);
      setTruncated(false);
      setPending(false);
      return;
    }
    setPending(true);
    const timer = window.setTimeout(() => {
      void api
        .workspaceGrep(sessionId, needle, SEARCH_LIMIT, grepOptions)
        .then((res) => {
          if (token !== seq.current) return;
          const next = res.items ?? [];
          setItems(next);
          setTruncated(Boolean(res.truncated));
          setIndex((current) => Math.min(current, Math.max(0, next.length - 1)));
          setError(res.error ?? null);
        })
        .catch(() => {
          if (token !== seq.current) return;
          setItems([]);
          setTruncated(false);
          setError("Search failed. Try again.");
        })
        .finally(() => {
          if (token === seq.current) setPending(false);
        });
    }, 120);
    return () => window.clearTimeout(timer);
    // searchKey stands for the query and every option.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, searchKey, stamp]);

  useEffect(() => setIndex(0), [searchKey]);

  // Files moved on, so line numbers may have too. Wait until someone is looking.
  const stale = useRef(false);
  useEffect(() => {
    function onChanged(event: Event) {
      const changed = (event as CustomEvent<{ sessionId?: string }>).detail?.sessionId;
      if (!changed || changed === sessionId) stale.current = true;
      if (visible && stale.current) {
        stale.current = false;
        setStamp((current) => current + 1);
      }
    }
    if (visible && stale.current) {
      stale.current = false;
      setStamp((current) => current + 1);
    }
    window.addEventListener("locus:workspace-changed", onChanged);
    return () => window.removeEventListener("locus:workspace-changed", onChanged);
  }, [sessionId, visible]);

  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" });
  }, [index]);

  async function runReplace(write: boolean) {
    setBusy(true);
    setError(null);
    try {
      const res = await api.workspaceGrep(sessionId, needle, SEARCH_LIMIT, {
        ...grepOptions,
        replace,
        ...(write ? {} : { preview: true }),
      });
      if (res.error) {
        setError(res.error);
        return;
      }
      const lines = res.replaced ?? 0;
      const files = res.files ?? 0;
      if (!write) {
        setPreview({ items: res.items ?? [], lines, files });
        return;
      }
      setPreview(null);
      setDone({
        text: `Changed ${plural(lines, "line")} in ${plural(files, "file")}`,
        undoId: res.undoId,
      });
      setStamp((current) => current + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Replace failed");
    } finally {
      setBusy(false);
    }
  }

  async function undoReplace(undoId: string) {
    setBusy(true);
    setError(null);
    try {
      const res = await api.workspaceReplaceUndo(sessionId, undoId);
      setDone({
        text: res.skipped.length
          ? `Restored ${plural(res.restored, "file")}. Edited since, so left alone: ${res.skipped.join(", ")}`
          : `Restored ${plural(res.restored, "file")}`,
      });
      setStamp((current) => current + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not undo the replace");
    } finally {
      setBusy(false);
    }
  }

  const rows = preview?.items ?? items;
  const active = rows[index];
  const status =
    needle.length < 2
      ? "Type at least two characters"
      : error
        ? error
        : pending && !rows.length
          ? "Searching…"
          : rows.length
            ? ""
            : preview
              ? "Nothing would change"
              : "No matching code";

  return (
    <div
      className="workspace-search"
      role="search"
      aria-label="Search in files"
      onKeyDown={(event) => {
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        if (!rows.length) return;
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        setIndex((current) => (current + step + rows.length) % rows.length);
      }}
    >
      <div className="workspace-search-form">
        <div className="workspace-search-field">
          <input
            ref={input}
            className="workspace-find-replace"
            value={query}
            placeholder="Search in files"
            aria-label="Search in files"
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || !active) return;
              event.preventDefault();
              onOpen(active.path, active.line);
            }}
          />
          <FindToggles value={options} onChange={setOptions} />
        </div>
        <input
          className="workspace-find-replace"
          value={replace}
          placeholder="Replace"
          aria-label="Replace in files"
          onChange={(event) => setReplace(event.target.value)}
        />
        <input
          className="workspace-find-replace"
          value={glob}
          placeholder="Include, such as *.ts"
          aria-label="Include glob"
          onChange={(event) => setGlob(event.target.value)}
        />
        <input
          className="workspace-find-replace"
          value={exclude}
          placeholder="Exclude, such as dist/**"
          aria-label="Exclude glob"
          onChange={(event) => setExclude(event.target.value)}
        />
        {preview ? (
          <>
            <button
              type="button"
              className="btn small"
              disabled={busy || !preview.lines}
              onClick={() => void runReplace(true)}
            >
              Change {plural(preview.lines, "line")} in {plural(preview.files, "file")}
            </button>
            <button type="button" className="btn small ghost" onClick={() => setPreview(null)}>
              Cancel
            </button>
          </>
        ) : (
          <button
            type="button"
            className="btn small"
            disabled={busy || pending || !items.length || Boolean(error)}
            onClick={() => void runReplace(false)}
          >
            Preview replace
          </button>
        )}
      </div>
      {done ? (
        <p className="workspace-search-done" role="status">
          {done.text}
          {done.undoId ? (
            <button
              type="button"
              className="btn small ghost"
              disabled={busy}
              onClick={() => void undoReplace(done.undoId!)}
            >
              Undo replace
            </button>
          ) : null}
        </p>
      ) : null}
      {status ? (
        <p className="hint" role={error ? "alert" : undefined}>
          {status}
        </p>
      ) : null}
      {rows.length ? (
        <>
          <ul
            ref={list}
            className="workspace-search-results"
            role="listbox"
            aria-label={preview ? "Lines that would change" : "Search results"}
          >
            {rows.map((hit, i) => (
              <li key={`${hit.path}:${hit.line}`}>
                <button
                  type="button"
                  role="option"
                  aria-selected={i === index}
                  className={i === index ? "on" : ""}
                  onClick={() => {
                    setIndex(i);
                    onOpen(hit.path, hit.line);
                  }}
                >
                  <span className="workspace-search-path" title={hit.path}>
                    {hit.path}:{hit.line}
                  </span>
                  {preview ? (
                    <span className="workspace-search-change">
                      <del>{hit.text}</del>
                      <ins>{hit.after}</ins>
                    </span>
                  ) : (
                    <span className="workspace-search-text" title={hit.text}>
                      <Highlighted text={hit.text} query={needle} options={options} />
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>
          <p className="hint">
            {preview
              ? preview.lines > rows.length
                ? `Showing ${rows.length} of ${preview.lines.toLocaleString()} lines. All of them will change.`
                : "Files with unsaved edits keep them and show a conflict."
              : `${rows.length.toLocaleString()} ${rows.length === 1 ? "match" : "matches"}${truncated ? ", more not shown" : ""}`}
          </p>
        </>
      ) : null}
    </div>
  );
}

function Highlighted({
  text,
  query,
  options,
}: {
  text: string;
  query: string;
  options: FindOptions;
}) {
  const { matches } = findMatches(text, query, options);
  if (!matches.length) return text;
  return (
    <>
      {matches.map((match, i) => (
        <span key={match.from}>
          {text.slice(matches[i - 1]?.to ?? 0, match.from)}
          <mark>{text.slice(match.from, match.to)}</mark>
        </span>
      ))}
      {text.slice(matches.at(-1)!.to)}
    </>
  );
}
