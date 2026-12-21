import { useMemo, useState } from "react";
import { lineDiff } from "@locus/shared";
import { api } from "@/lib/api";
import { askConfirm } from "@/lib/dialog";
import { highlightSource } from "@/lib/highlight";
import { csvRows, download, type Artifact } from "@/lib/chatDesk";
import { RichPreview } from "./ChatActivity";

function Grid({ source }: { source: string }) {
  const [sort, setSort] = useState(0),
    [filter, setFilter] = useState("");
  const [headers, ...rows] = useMemo(() => csvRows(source), [source]);
  if (!headers) return <p>Empty table</p>;
  const shown = rows.filter((r) => r.join(" ").toLowerCase().includes(filter.toLowerCase()));
  const col = Math.abs(sort) - 1;
  if (sort)
    shown.sort(
      (a, b) =>
        Math.sign(sort) * (a[col] ?? "").localeCompare(b[col] ?? "", undefined, { numeric: true }),
    );
  const max = Math.max(1, ...shown.slice(0, 200).map((r) => Math.abs(Number(r[1])) || 0));
  return (
    <>
      <input
        placeholder="Filter rows"
        aria-label="Filter rows"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
      />
      <p>{shown.length} rows · showing up to 200</p>
      <table>
        <thead>
          <tr>
            {headers.map((h, i) => (
              <th key={i}>
                <button
                  className="btn small"
                  onClick={() => setSort(sort === i + 1 ? -sort : i + 1)}
                >
                  {h} ↕
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {shown.slice(0, 200).map((r, i) => (
            <tr key={i}>
              {r.map((v, j) => (
                <td key={j}>
                  {v}
                  {j === 1 && v && Number.isFinite(Number(v)) && (
                    <meter value={Math.abs(Number(v))} max={max} />
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

function Preview({ item }: { item: Artifact }) {
  const { language, source } = item;
  if (language === "csv") return <Grid source={source} />;
  if (language === "image") return <img alt={item.name} src={"data:image/png;base64," + source} />;
  if (language === "svg")
    return (
      <img alt={item.name} src={"data:image/svg+xml;charset=utf-8," + encodeURIComponent(source)} />
    );
  if (["html", "mermaid", "markdown", "md"].includes(language))
    return <RichPreview language={language} source={source} />;
  if (language === "json") {
    try {
      return <pre>{JSON.stringify(JSON.parse(source), null, 2)}</pre>;
    } catch {
      return <pre>{source}</pre>;
    }
  }
  return <pre dangerouslySetInnerHTML={{ __html: highlightSource(source, language) }} />;
}

export function ArtifactView({
  sessionId,
  item,
  items,
  choose,
  insert,
  open,
}: {
  sessionId: string;
  item: Artifact;
  items: Artifact[];
  choose: (id: string) => void;
  insert: (s: string) => void;
  open: (s: string) => void;
}) {
  const [mode, setMode] = useState("Preview"),
    [width, setWidth] = useState("100%"),
    [wrap, setWrap] = useState(true),
    [query, setQuery] = useState(""),
    [lines, setLines] = useState(true),
    [path, setPath] = useState(item.name.startsWith("Snippet ") ? "" : item.name),
    [error, setError] = useState(""),
    [original, setOriginal] = useState<string>(),
    [busy, setBusy] = useState(false);
  const [selection, setSelection] = useState("");
  const image = item.language === "image";
  async function review(apply = false) {
    setError("");
    setBusy(true);
    try {
      const file = await api.workspaceFile(sessionId, path);
      if (!apply) {
        setOriginal(file.content);
        setMode("Diff");
        return;
      }
      if (file.content !== original) throw Error("The file changed. Review it again.");
      await api.saveWorkspaceFile(sessionId, path, item.source);
      setOriginal(undefined);
      setMode("Preview");
      open(path);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="desk-art">
      <select
        aria-label="Artefact history"
        value={item.id}
        onChange={(e) => choose(e.target.value)}
      >
        {items.map((a, i) => (
          <option key={a.id} value={a.id}>
            {i + 1} · {a.name}
          </option>
        ))}
      </select>
      <div className="desk-row">
        {(image ? ["Preview"] : ["Preview", "Code", "History"]).map((x) => (
          <button key={x} aria-pressed={mode === x} onClick={() => setMode(x)}>
            {x}
          </button>
        ))}
        <select aria-label="Preview width" value={width} onChange={(e) => setWidth(e.target.value)}>
          <option value="100%">Fit</option>
          <option value="375px">Phone</option>
          <option value="768px">Tablet</option>
          <option value="1200px">Desktop</option>
        </select>
      </div>
      <div
        className="desk-scroll"
        onMouseUp={() => setSelection(window.getSelection()?.toString().trim() ?? "")}
      >
        {mode === "History" ? (
          items
            .filter(
              (a) =>
                a.name === item.name ||
                (item.name.startsWith("Snippet ") && a.language === item.language),
            )
            .map((a) => (
              <button
                key={a.id}
                className="chat-result"
                onClick={() => {
                  choose(a.id);
                  setMode("Preview");
                }}
              >
                {a.name} · {a.id === item.id ? "current" : a.source.slice(0, 80)}
              </button>
            ))
        ) : mode === "Diff" ? (
          <pre>
            {lineDiff(original ?? "", item.source).map((r, i) => (
              <span key={i} data-kind={r.kind}>
                {r.kind === "add" ? "+" : r.kind === "del" ? "−" : " "}
                {r.text}
                {"\n"}
              </span>
            ))}
          </pre>
        ) : mode === "Code" ? (
          <>
            <div className="desk-row">
              <input
                type="search"
                aria-label="Filter code lines"
                placeholder="Filter code lines"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              <button aria-pressed={lines} onClick={() => setLines(!lines)}>
                Lines
              </button>
              <button aria-pressed={wrap} onClick={() => setWrap(!wrap)}>
                Wrap
              </button>
            </div>
            <pre className="desk-code" style={{ whiteSpace: wrap ? "pre-wrap" : "pre" }}>
              {item.source.split("\n").map((line, i) =>
                !line.toLowerCase().includes(query.toLowerCase()) ? null : (
                  <span key={i}>
                    {lines && <b>{i + 1}</b>}
                    <code
                      dangerouslySetInnerHTML={{ __html: highlightSource(line, item.language) }}
                    />
                    {"\n"}
                  </span>
                ),
              )}
            </pre>
          </>
        ) : (
          <div style={{ width }}>
            <Preview item={item} />
          </div>
        )}
      </div>
      <div className="desk-row">
        <button
          onClick={() =>
            download(
              item.name,
              image
                ? new Blob([Uint8Array.from(atob(item.source), (c) => c.charCodeAt(0))])
                : item.source,
            )
          }
        >
          Export
        </button>
        {!image && (
          <>
            <button
              onClick={() =>
                navigator.clipboard
                  .writeText(item.source)
                  .catch(() => setError("Clipboard unavailable"))
              }
            >
              Copy
            </button>
            <button
              onClick={() =>
                insert("Revise " + item.name + " as follows.\n\n" + (selection || item.source))
              }
            >
              {selection ? "Revise selection" : "Ask for revision"}
            </button>
          </>
        )}
      </div>
      {!image && (
        <div className="desk-row">
          <input
            disabled={busy}
            placeholder="Existing workspace path"
            aria-label="Existing workspace path"
            value={path}
            onChange={(e) => {
              setPath(e.target.value);
              setOriginal(undefined);
              setMode("Preview");
            }}
          />
          <button disabled={!path} onClick={() => open(path)}>
            Open in IDE
          </button>
          <button disabled={!path || busy} onClick={() => void review()}>
            Review replacement
          </button>
          {mode === "Diff" && original !== undefined && (
            <button
              disabled={busy}
              onClick={async () => {
                if (
                  await askConfirm({
                    title: "Replace " + path + "?",
                    body: "This overwrites the whole saved file with this snippet. Check for unsaved editor changes first.",
                    danger: true,
                    confirmLabel: "Replace file",
                  })
                )
                  void review(true);
              }}
            >
              Apply replacement
            </button>
          )}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
