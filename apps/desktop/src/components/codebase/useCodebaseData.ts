import { useCallback, useEffect, useRef, useState } from "react";
import type {
  ChangeStack,
  ChangeStackRevision,
  IssueDetail,
  IssueListState,
  IssueRef,
  LinkedRepo,
  LoadPathReview,
  PullListState,
  PullRequestDetail,
  PullRequestRef,
} from "@locus/shared";
import { api } from "@/lib/api";
import { useKeptText } from "@/lib/codebaseNav";
import { peekIssueDetail, peekIssueList } from "@/lib/issueCache";
import { peekPullDetail, peekPullList } from "@/lib/pullCache";
import { useStore } from "@/state/store";
import type { RepoActions } from "./useRepoActions";

const MERGEABLE_RETRY_MS = 3_000;
const PENDING_CHECKS_MS = 30_000;

const messageOf = (err: unknown, fallback: string) =>
  err instanceof Error ? err.message : fallback;

export interface CachedList<T> {
  rows: T[];
  loading: boolean;
  /** A list has arrived, so an empty one really is empty. */
  ready: boolean;
  error: string | null;
  /** Ask the forge again. */
  reload: () => Promise<void>;
}

/** A forge list that shows the cached copy at once, then fetches when that copy is old. */
function useCachedList<T>(input: {
  /** Null while there is nothing to load. */
  key: string | null;
  retry: number;
  fallback: string;
  peek: () => { rows: T[]; fresh: boolean } | undefined;
  load: (opts?: { fresh?: boolean }) => Promise<T[]>;
}): CachedList<T> {
  const [state, setState] = useState<Omit<CachedList<T>, "reload">>({
    rows: [],
    loading: false,
    ready: false,
    error: null,
  });
  const latest = useRef(input);
  latest.current = input;
  const { key, retry } = input;

  const fetchRows = useCallback(async (opts?: { fresh?: boolean }) => {
    const { key: asked, load, fallback } = latest.current;
    // Another repo or filter may be showing by the time this answers.
    const still = () => latest.current.key === asked;
    try {
      const rows = await load(opts);
      if (still()) setState({ rows, loading: false, ready: true, error: null });
    } catch (err) {
      if (still()) setState((now) => ({ ...now, loading: false, error: messageOf(err, fallback) }));
    }
  }, []);

  useEffect(() => {
    const cached = key ? latest.current.peek() : undefined;
    setState({
      rows: cached?.rows ?? [],
      loading: Boolean(key) && !cached,
      ready: Boolean(cached),
      error: null,
    });
    if (key && !cached?.fresh) void fetchRows();
  }, [key, retry, fetchRows]);

  const reload = useCallback(() => fetchRows({ fresh: true }), [fetchRows]);
  return { ...state, reload };
}

export function usePullList(
  repoId: string | undefined,
  state: PullListState,
  retry: number,
): CachedList<PullRequestRef> {
  return useCachedList({
    key: repoId ? `${repoId}:${state}` : null,
    retry,
    fallback: "Could not load pull requests",
    peek: () => peekPullList(repoId!, state),
    load: (opts) => api.repoPulls(repoId!, state, opts),
  });
}

export function useIssueList(
  repoId: string | undefined,
  state: IssueListState,
  retry: number,
): CachedList<IssueRef> {
  return useCachedList({
    key: repoId ? `${repoId}:${state}` : null,
    retry,
    fallback: "Could not load issues",
    peek: () => peekIssueList(repoId!, state),
    load: (opts) => api.repoIssues(repoId!, state, opts),
  });
}

/** The selected pull request, kept in the store so the rest of the app can read it. */
export function usePullDetail(repoId: string | undefined, number: number | null) {
  const { state, dispatch } = useStore();
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const active = state.activePull;
  const pull: PullRequestDetail | undefined =
    active && active.repoId === repoId && active.number === number ? active : undefined;

  useEffect(() => {
    setError(null);
    if (!repoId || !number) {
      dispatch({ type: "pull", pull: null });
      return;
    }
    const cached = peekPullDetail(repoId, number);
    if (cached) dispatch({ type: "pull", pull: cached.pull });
    if (cached?.fresh && !retry) return;
    let cancelled = false;
    void api
      .repoPull(repoId, number)
      .then((detail) => {
        if (!cancelled) dispatch({ type: "pull", pull: detail });
      })
      .catch((err) => {
        if (!cancelled) setError(messageOf(err, "Could not load pull request"));
      });
    return () => {
      cancelled = true;
    };
  }, [repoId, number, retry, dispatch]);

  // GitHub works out whether a pull can merge only after someone asks, and checks keep running.
  // Ask again on our own instead of leaving "checking" on screen.
  const open = pull?.state === "open" || pull?.state === "draft";
  const unsure = open && pull?.mergeable === "unknown";
  const pending =
    open && pull?.checks.some((row) => row.status === "queued" || row.status === "in_progress");
  const askedFor = useRef("");
  useEffect(() => {
    if (!repoId || !number || (!unsure && !pending)) return;
    const once = `${repoId}:${number}:${pull?.headSha}`;
    const first = unsure && askedFor.current !== once;
    if (!first && !pending) return;
    if (first) askedFor.current = once;
    let cancelled = false;
    const id = window.setInterval(
      () => {
        if (first) window.clearInterval(id);
        if (document.visibilityState === "hidden") return;
        void api
          .repoPull(repoId, number, { fresh: true })
          .then((detail) => {
            if (!cancelled) dispatch({ type: "pull", pull: detail });
          })
          .catch(() => undefined);
      },
      first ? MERGEABLE_RETRY_MS : PENDING_CHECKS_MS,
    );
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [repoId, number, unsure, pending, pull, dispatch]);

  return { pull, error, reload: () => setRetry((n) => n + 1) };
}

/** The selected issue, kept in the store like the selected pull request. */
export function useIssueDetail(repoId: string | undefined, number: number | null) {
  const { state, dispatch } = useStore();
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const active = state.activeIssue;
  const issue: IssueDetail | undefined =
    active && active.repoId === repoId && active.number === number ? active : undefined;

  useEffect(() => {
    setError(null);
    if (!repoId || !number) {
      dispatch({ type: "issue", issue: null });
      return;
    }
    const cached = peekIssueDetail(repoId, number);
    if (cached) dispatch({ type: "issue", issue: cached.issue });
    if (cached?.fresh && !retry) return;
    let cancelled = false;
    void api
      .repoIssue(repoId, number)
      .then((detail) => {
        if (!cancelled) dispatch({ type: "issue", issue: detail });
      })
      .catch((err) => {
        if (!cancelled) setError(messageOf(err, "Could not load issue"));
      });
    return () => {
      cancelled = true;
    };
  }, [repoId, number, retry, dispatch]);

  return { issue, error, reload: () => setRetry((n) => n + 1) };
}

export type PullBrief = ReturnType<typeof usePullBrief>;

/** The load path, its notes, and the change stack for one pull request. */
export function usePullBrief(input: {
  repo: LinkedRepo;
  number: number;
  pull: PullRequestDetail | undefined;
  stackOpen: boolean;
  actions: Pick<RepoActions, "run">;
}) {
  const { number, pull, stackOpen, actions } = input;
  const repoId = input.repo.id;
  const [loadPath, setLoadPath] = useState<LoadPathReview | null>(null);
  const [notes, setNotes] = useKeptText(`notes:${repoId}:${number}`, loadPath?.notes);
  const [stack, setStack] = useState<ChangeStack | null>(null);
  const [revisions, setRevisions] = useState<ChangeStackRevision[]>([]);
  const [viewSha, setViewSha] = useState("");
  const [summarizing, setSummarizing] = useState(false);
  const summarizedHead = useRef<string | null>(null);

  function showStack(next: ChangeStack) {
    setStack(next);
    setViewSha(next.headSha);
  }

  useEffect(() => {
    let cancelled = false;
    const live = <T>(show: (value: T) => void) => {
      return (value: T) => {
        if (!cancelled) show(value);
      };
    };
    void api.repoPullLoadPath(repoId, number).then(
      live(setLoadPath),
      live(() => setLoadPath(null)),
    );
    void api.repoPullChangeStack(repoId, number).then(
      live(showStack),
      live(() => setStack(null)),
    );
    void api.listPullChangeStackRevisions(repoId, number).then(
      live((next) => setRevisions(next.revisions)),
      live(() => setRevisions([])),
    );
    return () => {
      cancelled = true;
    };
  }, [repoId, number, pull?.files.length, pull?.headSha]);

  // The first look at the Stack tab asks a model to put the layers into words.
  useEffect(() => {
    if (!stackOpen || !stack || stack.source !== "heuristic") return;
    if (viewSha && pull?.headSha && viewSha !== pull.headSha) return;
    if (summarizedHead.current === stack.headSha) return;
    const sha = stack.headSha;
    let cancelled = false;
    setSummarizing(true);
    void api
      .summarizePullChangeStack(repoId, number)
      .then((next) => {
        if (cancelled) return;
        showStack(next);
        return api.listPullChangeStackRevisions(repoId, number);
      })
      .then((next) => {
        if (!cancelled && next) setRevisions(next.revisions);
      })
      .catch(() => undefined)
      .finally(() => {
        if (cancelled) return;
        summarizedHead.current = sha;
        setSummarizing(false);
      });
    return () => {
      cancelled = true;
    };
  }, [stackOpen, repoId, number, stack, viewSha, pull?.headSha]);

  async function saveNotes() {
    const next = await api.patchPullLoadPath(repoId, number, { notes });
    setLoadPath(next);
    setNotes(undefined);
  }

  return {
    loadPath,
    notes,
    setNotes,
    stack,
    revisions,
    viewSha,
    summarizing,
    saveNotes: () => actions.run("Could not save load path notes", saveNotes),
    /** Save notes that were typed but not saved, so the agent reads them. */
    flushNotes: async () => {
      if (notes.trim() !== (loadPath?.notes ?? "").trim()) await saveNotes();
    },
    refreshStack: () =>
      actions.run("Could not update change stack", async () => {
        summarizedHead.current = null;
        const next = await api.refreshPullChangeStack(repoId, number);
        showStack(next);
        summarizedHead.current = next.headSha;
        setRevisions((await api.listPullChangeStackRevisions(repoId, number)).revisions);
      }),
    viewRevision: (sha: string) =>
      actions.run("Could not load change stack snapshot", async () =>
        showStack(await api.repoPullChangeStack(repoId, number, { sha })),
      ),
  };
}
