import type { AgentSession, SessionSurface } from "./session.js";

/**
 * Prompt sent to the bundled sample repo agent (`POST /api/sample-task`). It names the file,
 * the block and the test command so small local models land the fix on the first try.
 */
export const SAMPLE_TASK_PROMPT =
  'The receipt in index.html shows the wrong total, and `npm test` fails. The cart logic is the <script id="cart"> block in index.html. Find the bug, fix it there, and run `npm test` until it passes.';

export const SAMPLE_TASK_TITLE = "Sample task: fix the receipt";

/** Parent chat of a sample race; each racer is titled `${SAMPLE_RACE_TITLE} · N Provider`. */
export const SAMPLE_RACE_TITLE = "Sample race: fix the receipt";

/** Agents in a sample race. */
export const SAMPLE_RACE_SIZE = 3;

/** The page the sample agents fix; opened in the Files pane's Browser view. */
export const SAMPLE_PAGE = "index.html";

export interface SampleTaskInput {
  /** Defaults to the first enabled provider. */
  providerId?: string;
  /** Defaults to the provider's default model. */
  model?: string;
  surface?: SessionSurface;
  /**
   * Race SAMPLE_RACE_SIZE agents on the sample, each in its own worktree, and end in Compare.
   * Distinct providers and models go first; the picked one is always racer 1.
   */
  race?: boolean;
}

/** Reply of `POST /api/sample-task`. */
export interface SampleTaskResult {
  /** The chat to open: the single agent, or the race's parent. */
  session: AgentSession;
  /** Racers, when the sample ran as a race. */
  workers?: AgentSession[];
  /** Why a requested race ran as one agent instead. */
  raceError?: string;
}

/** A sample task chat, a sample race parent, or one of its racers. */
export function isSampleSession(session: { title?: string } | null | undefined): boolean {
  const title = session?.title ?? "";
  return title.startsWith(SAMPLE_TASK_TITLE) || title.startsWith(SAMPLE_RACE_TITLE);
}
