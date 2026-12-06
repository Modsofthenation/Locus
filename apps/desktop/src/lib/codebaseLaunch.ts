import type { AgentSession, CreateSessionInput, LinkedRepo, LocusConfig } from "@locus/shared";
import { isIdeSession, shortRepoName } from "@locus/shared";
import { loadLastAgent, resolveAgentDefaults } from "./lastAgent";
import {
  firstHunkLine,
  prCommentMarks,
  type WorkspaceOpenPrDetail,
  type WorkspacePrCommentMark,
} from "./workspaceOpenPr";

export function ideSessionFor(
  sessions: AgentSession[],
  repoId: string | undefined,
): AgentSession | undefined {
  if (!repoId) return undefined;
  return sessions.find((row) => isIdeSession(row) && row.repoId === repoId && !row.archived);
}

export function ideSessionCreateInput(repo: LinkedRepo, config: LocusConfig): CreateSessionInput {
  const defaults = resolveAgentDefaults(config, "ubuntu", loadLastAgent());
  return {
    title: shortRepoName(repo.checkout.url, repo.name),
    os: "ubuntu",
    templateId:
      defaults.templateId || config.templates.find((row) => row.os === "ubuntu")?.id || "host",
    kind: "ide",
    runtime: "host",
    providerId: defaults.providerId,
    model: defaults.model,
    startVm: false,
    vision: "off",
    repoId: repo.id,
  };
}

export function prIdeOpenDetail(input: {
  sessionId: string;
  pull: { files: Array<{ path?: string; patch?: string }> };
  pullFiles: Array<{ path: string; hunks: Array<{ newStart?: number }> }>;
  comments: Array<{
    path?: string;
    line?: number;
    body: string;
    author?: string;
    side?: "LEFT" | "RIGHT";
  }>;
  focus?: { path?: string; line?: number };
}): WorkspaceOpenPrDetail {
  const files = input.pullFiles.map((file) => file.path).filter(Boolean);
  const focusPath = input.focus?.path ?? files[0];
  const patch = input.pull.files.find((file) => file.path === focusPath)?.patch;
  const fromHunk = input.pullFiles.find((file) => file.path === focusPath)?.hunks[0]?.newStart;
  return {
    sessionId: input.sessionId,
    files: files.length ? files : focusPath ? [focusPath] : [],
    comments: prCommentMarks(input.comments),
    focus: focusPath
      ? { path: focusPath, line: input.focus?.line ?? firstHunkLine(patch) ?? fromHunk }
      : undefined,
  };
}

export type { WorkspaceOpenPrDetail, WorkspacePrCommentMark };
