import { useState, type ReactNode } from "react";
import { isDraftPull, type PullRequestRef } from "@locus/shared";
import { PULL_NEED_LABEL, pullNeed, sameUser } from "@/lib/pullInbox";

export function formatUpdatedPhrase(iso?: string, now = Date.now()): string | undefined {
  const label = formatPrCreated(iso, now);
  return label === "—" ? undefined : `updated ${label}`;
}

export function formatPrCreated(iso?: string, now = Date.now()): string {
  if (!iso) return "—";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "—";
  const sec = Math.max(0, Math.round((now - t) / 1000));
  if (sec < 86400 * 7) return formatRelativePhrase(iso, now) ?? "—";
  const d = new Date(t);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function formatRelativePhrase(iso?: string, now = Date.now()): string | undefined {
  if (!iso) return undefined;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return undefined;
  const sec = Math.max(0, Math.round((now - t) / 1000));
  if (sec < 45) return "just now";
  if (sec < 3600) return plural(Math.max(1, Math.floor(sec / 60)), "minute");
  if (sec < 86400) return plural(Math.floor(sec / 3600), "hour");
  if (sec < 86400 * 7) return plural(Math.floor(sec / 86400), "day");
  return undefined;
}

function plural(count: number, unit: string): string {
  return `${count} ${unit}${count === 1 ? "" : "s"} ago`;
}

function authorInitials(name?: string): string {
  if (!name?.trim()) return "?";
  const parts = name
    .trim()
    .split(/[\s._-]+/)
    .filter(Boolean);
  if (parts.length >= 2) return `${parts[0]![0]!}${parts[1]![0]!}`.toUpperCase();
  return name.trim().slice(0, 2).toUpperCase();
}

function avatarSrc(row: PullRequestRef): string | undefined {
  if (row.authorAvatarUrl) return row.authorAvatarUrl;
  if (row.forge === "github" && row.author) {
    return `https://github.com/${encodeURIComponent(row.author)}.png?size=48`;
  }
  return undefined;
}

function statusBadge(row: PullRequestRef): { label: string; tone: string } | undefined {
  if (isDraftPull(row)) return { label: "Draft", tone: "draft" };
  if (row.state === "merged") return { label: "Merged", tone: "merged" };
  if (row.state === "closed") return { label: "Closed", tone: "closed" };
  return undefined;
}

/** One open pull request as a line: what it is, where, and what it is waiting for. */
export function PullRow(props: {
  row: PullRequestRef;
  /** The person looking. */
  me?: string;
  /** Named when rows from several repos sit together. */
  repoName?: string;
  onOpen: () => void;
}) {
  const { row, me } = props;
  const need = pullNeed(row, me);
  const running = need === "waiting" && row.checkState === "pending";
  return (
    <li>
      <button type="button" className="cb-pull-row" onClick={props.onOpen}>
        <PullSummaryCell row={row} />
        <span className="cb-pull-where">
          {props.repoName ??
            (row.reviewers?.length ? `Reviewers: ${row.reviewers.join(", ")}` : "No reviewers")}
        </span>
        <span className={`cb-need is-${running ? "running" : need}`}>
          {running ? "Checks running" : PULL_NEED_LABEL[need]}
          {sameUser(row.author, me) ? " · yours" : ""}
        </span>
      </button>
    </li>
  );
}

export function PullSummaryCell(props: {
  row: PullRequestRef;
  /** Extra words after the author and number. */
  note?: ReactNode;
}) {
  const row = props.row;
  const badge = statusBadge(row);
  const updated = formatUpdatedPhrase(row.updatedAt);
  return (
    <span className="pr-summary">
      <AuthorAvatar row={row} />
      <span className="pr-summary-body">
        <span className="pr-summary-title">
          {badge ? <span className={`pr-draft-badge ${badge.tone}`}>{badge.label}</span> : null}
          <strong>{row.title}</strong>
        </span>
        <span className="pr-summary-sub">
          <span className="pr-summary-meta">
            {row.author ? <span className="pr-summary-author">{row.author}</span> : null}
            <span className="pr-id">#{row.number}</span>
            {updated ? <span>{updated}</span> : null}
          </span>
          {props.note}
        </span>
      </span>
    </span>
  );
}

function AuthorAvatar(props: { row: PullRequestRef }) {
  const [failed, setFailed] = useState(false);
  const src = avatarSrc(props.row);
  const initials = authorInitials(props.row.author);
  if (!src || failed) {
    return (
      <span className="pr-avatar pr-avatar-fallback" aria-hidden>
        {initials}
      </span>
    );
  }
  return (
    <span className="pr-avatar">
      <img src={src} alt="" onError={() => setFailed(true)} />
    </span>
  );
}

/** What a pull request is waiting for, in words. Nothing for one that is only waiting or done. */
export function PullSignals(props: { row: PullRequestRef; me?: string }) {
  const need = pullNeed(props.row, props.me);
  const running = props.row.checkState === "pending";
  if ((need === "waiting" && !running) || need === "draft" || need === "done") return null;
  return (
    <span className={`cb-need is-${need === "waiting" ? "running" : need}`}>
      {need === "waiting" ? "Checks running" : PULL_NEED_LABEL[need]}
    </span>
  );
}
