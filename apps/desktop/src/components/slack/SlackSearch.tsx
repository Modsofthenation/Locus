import { useEffect, useRef, useState } from "react";
import {
  conversationLabel,
  formatSlackTs,
  slackActivityMentionNames,
  slackActivityPreview,
  type SlackSearchHit,
} from "@locus/shared";
import { SearchField } from "@/components/layout/SearchField";
import { useStore } from "@/state/store";
import { api } from "@/lib/api";

export function SlackSearch() {
  const { state, dispatch } = useStore();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [hits, setHits] = useState<SlackSearchHit[]>([]);
  const [phase, setPhase] = useState<"loading" | "ready" | "error">("loading");
  const [active, setActive] = useState(0);
  const [retry, setRetry] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const q = query.trim();
  const expanded = open && q.length >= 2;
  const names = slackActivityMentionNames(state.slackStatus);

  useEffect(() => {
    if (!expanded) return;
    let cancelled = false;
    setPhase("loading");
    setHits([]);
    setActive(0);
    const timer = window.setTimeout(() => {
      void api.slackSearch(q).then(
        (rows) => {
          if (cancelled) return;
          setHits(rows);
          setPhase("ready");
        },
        () => {
          if (!cancelled) setPhase("error");
        },
      );
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [expanded, q, retry]);

  useEffect(() => {
    if (!open) return;
    function dismiss(e: PointerEvent) {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [open]);

  function jump(hit: SlackSearchHit) {
    setOpen(false);
    setQuery("");
    dispatch({ type: "selectSlackChannel", id: hit.channelId });
    dispatch({ type: "slackThread", ts: hit.threadTs || hit.ts });
  }

  return (
    <div
      className="slack-search"
      ref={root}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          e.stopPropagation();
          e.preventDefault();
          input.current?.focus();
          setOpen(false);
        }
      }}
    >
      <SearchField
        ref={input}
        className="search"
        wrapClassName="slack-search-wrap"
        value={query}
        placeholder="Search messages"
        aria-label="Search Slack messages"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={expanded}
        aria-controls={expanded ? "slack-results" : undefined}
        aria-activedescendant={expanded && hits[active] ? "slack-hit-" + active : undefined}
        onFocus={() => setOpen(true)}
        onClick={() => setOpen(true)}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (!expanded || !hits.length) return;
          if (e.key === "Enter") {
            e.preventDefault();
            jump(hits[active]!);
          }
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            const index = (active + (e.key === "ArrowDown" ? 1 : -1) + hits.length) % hits.length;
            setActive(index);
            document.getElementById("slack-hit-" + index)?.scrollIntoView?.({ block: "nearest" });
          }
        }}
      />
      {expanded && (
        <div className="slack-search-hits">
          <div role="status" className="slack-result-status">
            {phase === "loading"
              ? "Searching Slack…"
              : phase === "error"
                ? "Search failed"
                : hits.length
                  ? hits.length + " " + (hits.length === 1 ? "result" : "results")
                  : "No matches"}
            {phase === "error" && (
              <button
                className="btn small"
                onClick={() => {
                  input.current?.focus();
                  setRetry((n) => n + 1);
                }}
              >
                Retry
              </button>
            )}
          </div>
          <div id="slack-results" role="listbox" aria-label="Search results">
            {hits.map((hit, i) => {
              const channel = state.slackConversations.find((row) => row.id === hit.channelId);
              return (
                <button
                  type="button"
                  role="option"
                  aria-selected={active === i}
                  tabIndex={-1}
                  id={"slack-hit-" + i}
                  key={hit.channelId + ":" + hit.ts}
                  className="slack-search-hit"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => jump(hit)}
                >
                  <span className="slack-search-ch">
                    {channel ? conversationLabel(channel) : hit.channelName || hit.channelId} ·{" "}
                    {formatSlackTs(hit.ts)}
                  </span>
                  <span className="slack-search-tx">
                    {hit.userName && <strong>{hit.userName} </strong>}
                    {slackActivityPreview(hit.text, names)}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
