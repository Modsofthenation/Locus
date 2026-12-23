import { useSyncExternalStore } from "react";
import { parsePullReviewComments, type PullReviewCommentInput } from "@locus/shared";

/**
 * Where the Codebase pane is, and review comments that have not been sent yet. It lives outside
 * React so the sidebar can open the link form, and so leaving the section keeps your place.
 */
export const REPO_TABS = [
  "overview",
  "code",
  "pulls",
  "issues",
  "agents",
  "architecture",
  "settings",
] as const;
export type RepoTab = (typeof REPO_TABS)[number];

export type ReviewEvent = "COMMENT" | "APPROVE" | "REQUEST_CHANGES";

export interface ReviewDraft {
  comments: PullReviewCommentInput[];
  body: string;
  event: ReviewEvent;
}

export interface CodePlace {
  /** Empty for the default branch. */
  ref: string;
  path: string;
}

export interface CodebaseNav {
  /** The link form is open over the repo list. Never saved. */
  linking: boolean;
  tabs: Record<string, RepoTab>;
  code: Record<string, CodePlace>;
  drafts: Record<string, ReviewDraft>;
  /** Text typed into a box but not sent, by box. Never saved. */
  text: Record<string, string>;
}

const STORE_KEY = "locus.codebase";
const MAX_DRAFTS = 20;
const EMPTY_DRAFT: ReviewDraft = { comments: [], body: "", event: "COMMENT" };
const FIRST_NAV: CodebaseNav = { linking: false, tabs: {}, code: {}, drafts: {}, text: {} };

let current: CodebaseNav = restore();
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function set(patch: Partial<CodebaseNav>): void {
  current = { ...current, ...patch };
  try {
    const { tabs, code, drafts } = current;
    globalThis.localStorage?.setItem(STORE_KEY, JSON.stringify({ tabs, code, drafts }));
  } catch {
    // Storage is full or blocked: the place still holds until the window closes.
  }
  for (const listener of listeners) listener();
}

function entries(value: unknown): Array<[string, Record<string, unknown>]> {
  if (!value || typeof value !== "object") return [];
  return Object.entries(value).filter(
    (row): row is [string, Record<string, unknown>] =>
      Boolean(row[1]) && typeof row[1] === "object",
  );
}

function parseEvent(value: unknown): ReviewEvent {
  return value === "APPROVE" || value === "REQUEST_CHANGES" ? value : "COMMENT";
}

function restore(): CodebaseNav {
  try {
    const saved = JSON.parse(globalThis.localStorage?.getItem(STORE_KEY) ?? "null") as Record<
      string,
      unknown
    > | null;
    if (!saved || typeof saved !== "object") return FIRST_NAV;
    const text = (value: unknown) => (typeof value === "string" ? value : "");
    return {
      linking: false,
      tabs: Object.fromEntries(
        Object.entries((saved.tabs as object | null) ?? {}).filter((row) =>
          REPO_TABS.some((tab) => tab === row[1]),
        ),
      ),
      code: Object.fromEntries(
        entries(saved.code).map(([id, row]) => [id, { ref: text(row.ref), path: text(row.path) }]),
      ),
      drafts: Object.fromEntries(
        entries(saved.drafts).map(([key, row]) => [
          key,
          {
            comments: parsePullReviewComments(row.comments),
            body: text(row.body),
            event: parseEvent(row.event),
          },
        ]),
      ),
      text: {},
    };
  } catch {
    return FIRST_NAV;
  }
}

export function codebaseNav(): CodebaseNav {
  return current;
}

export function useCodebaseNav(): CodebaseNav {
  return useSyncExternalStore(subscribe, codebaseNav, codebaseNav);
}

export function resetCodebaseNav(): void {
  set(FIRST_NAV);
  try {
    globalThis.localStorage?.removeItem(STORE_KEY);
  } catch {
    // Nothing stored.
  }
}

export function showLinkRepo(linking: boolean): void {
  if (current.linking !== linking) set({ linking });
}

export function setRepoTab(repoId: string, tab: RepoTab): void {
  if (current.tabs[repoId] !== tab) set({ tabs: { ...current.tabs, [repoId]: tab } });
}

export function setCodePlace(repoId: string, place: Partial<CodePlace>): void {
  const now = current.code[repoId] ?? { ref: "", path: "" };
  set({ code: { ...current.code, [repoId]: { ...now, ...place } } });
}

export function reviewDraftKey(repoId: string, number: number): string {
  return `${repoId}:${number}`;
}

export function reviewDraft(nav: CodebaseNav, repoId: string, number: number): ReviewDraft {
  return nav.drafts[reviewDraftKey(repoId, number)] ?? EMPTY_DRAFT;
}

export function patchReviewDraft(
  repoId: string,
  number: number,
  patch: Partial<ReviewDraft>,
): void {
  const key = reviewDraftKey(repoId, number);
  const next = { ...reviewDraft(current, repoId, number), ...patch };
  const { [key]: _old, ...rest } = current.drafts;
  // The newest draft goes last, so the oldest ones are dropped first.
  const kept = Object.entries(rest).slice(-(MAX_DRAFTS - 1));
  const empty = !next.comments.length && !next.body.trim() && next.event === "COMMENT";
  set({ drafts: Object.fromEntries(empty ? kept : [...kept, [key, next]]) });
}

export function clearReviewDraft(repoId: string, number: number): void {
  patchReviewDraft(repoId, number, EMPTY_DRAFT);
}

/** Drop everything saved about a repo that was unlinked. */
export function forgetRepo(repoId: string): void {
  const without = <T>(rows: Record<string, T>, match: (key: string) => boolean) =>
    Object.fromEntries(Object.entries(rows).filter(([key]) => !match(key)));
  set({
    tabs: without(current.tabs, (key) => key === repoId),
    code: without(current.code, (key) => key === repoId),
    drafts: without(current.drafts, (key) => key.startsWith(`${repoId}:`)),
  });
}

export function setKeptText(key: string, value: string | undefined): void {
  const { [key]: _old, ...rest } = current.text;
  set({ text: value === undefined ? rest : { ...rest, [key]: value } });
}

/** `useState` for a text box whose words outlive a tab switch. Undefined goes back to `saved`. */
export function useKeptText(
  key: string,
  saved = "",
): [string, (value: string | undefined) => void] {
  const nav = useCodebaseNav();
  return [nav.text[key] ?? saved, (value) => setKeptText(key, value)];
}
