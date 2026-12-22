/**
 * Repo hooks and post-turn follow-ups: design adherence, lint feedback, review verdicts, generation quality, Studio continue, and coding verify.
 */
import type { AgentSession } from "@locus/shared";
import {
  isSampleSession,
  isCanvasSession,
  isCodingLoopSession,
  isDesignSession,
  isGameSession,
  isAssetSession,
  isReviewSession,
  turnUserPrompt,
  applyDesignTune,
  designTokenCssVars,
  enforceDesignAdherence,
  formatAdherenceNudge,
  DESIGN_ADHERENCE_NEEDS_HUMAN,
  resolveDesignPalette,
  hooksForTool,
  gameFollowUpNeedsHuman,
  gameIterateUnchangedNeedsHuman,
  assetIterateUnchangedNeedsHuman,
  designIterateUnchangedNeedsHuman,
  isDesignCanvasPath,
  resolveDesignSystem,
} from "@locus/shared";
import { type ToolRequest, type ToolResult } from "@locus/guest-agent";
import { lintOutputLooksLikeMissingDeps, loadRepoHooks, runRepoHook } from "../core/hooks.js";
import { runWorkspaceVerify } from "../core/verify.js";
import {
  codingTurnNeedsHuman,
  parseReviewSessionVerdict,
  isCleanPass,
  formatVerdictFailure,
  reviewPassNeedsInspect,
  REVIEW_PASS_NEEDS_INSPECT,
  shouldApplyReviewVerdict,
  generationQualityNeedsHuman,
} from "@locus/shared";
import { now, type SessionInternals } from "./sessionInternals.js";
import { latestGamePlaytest } from "./gameReview.js";

export async function leftoverAdherenceNudge(
  svc: SessionInternals,
  session: AgentSession,
  html?: string | null,
): Promise<string | undefined> {
  if (!html?.trim() || !isCanvasSession(session)) return undefined;
  try {
    const systems = await svc.store.loadDesignSystems();
    const system = resolveDesignSystem(session.designSystemId, systems);
    const issues = enforceDesignAdherence(html, {
      kit: Boolean(system?.kit),
      palette: session.paletteOff
        ? undefined
        : resolveDesignPalette(session.palette ?? system?.palette),
      tokenCss: system ? designTokenCssVars(applyDesignTune(system, session.designTune)) : "",
      tokens: system?.tokens,
    }).issues;
    return issues.length ? formatAdherenceNudge(issues) : undefined;
  } catch {
    return undefined;
  }
}

export async function appendDesignAdherence(
  svc: SessionInternals,
  session: AgentSession,
  req: ToolRequest,
  result: ToolResult,
  opts?: { ignoreAllowlist?: boolean },
): Promise<ToolResult> {
  if (session.offline || opts?.ignoreAllowlist || !result.ok) return result;
  if (!isCanvasSession(session)) return result;
  if (req.name !== "file_write" && req.name !== "apply_patch") return result;
  const path = req.name === "file_write" && typeof req.args.path === "string" ? req.args.path : "";
  const isCanvas =
    isDesignCanvasPath(path) ||
    (req.name === "apply_patch" &&
      typeof req.args.patch === "string" &&
      /index\.html/i.test(req.args.patch));
  if (!isCanvas) return result;
  try {
    const canvas = await svc.design.readCanvas(session.id);
    if (!canvas.html?.trim()) return result;
    const systems = await svc.store.loadDesignSystems();
    const system = resolveDesignSystem(session.designSystemId, systems);
    const enforced = enforceDesignAdherence(canvas.html, {
      kit: Boolean(system?.kit),
      palette: session.paletteOff
        ? undefined
        : resolveDesignPalette(session.palette ?? system?.palette),
      tokenCss: system ? designTokenCssVars(applyDesignTune(system, session.designTune)) : "",
      tokens: system?.tokens,
    });
    if (enforced.patched && enforced.html !== canvas.html) {
      await svc.workspace.writeWorkspace(session.id, "index.html", enforced.html);
    }
    if (enforced.issues.length) {
      svc.canvasAdherence.set(session.id, formatAdherenceNudge(enforced.issues));
      const extra = formatAdherenceNudge(enforced.issues);
      return { ...result, output: result.output ? `${result.output}\n\n${extra}` : extra };
    }
    svc.canvasAdherence.delete(session.id);
  } catch {
    /* preview still restyles */
  }
  return result;
}

export async function appendLintFeedback(
  svc: SessionInternals,
  session: AgentSession,
  req: ToolRequest,
  result: ToolResult,
  opts?: { ignoreAllowlist?: boolean },
): Promise<ToolResult> {
  if (session.offline || opts?.ignoreAllowlist) return result;
  let next = result;
  if (result.ok && (req.name === "file_write" || req.name === "apply_patch")) {
    const lint = await runWorkspaceVerify(svc.workspaceRoot(session), "lint", {
      skipSlow: true,
    });
    if (lint.ran && !lint.ok) {
      const extra =
        lint.failureKind === "missing-toolchain"
          ? `Lint skipped: \`${lint.command ?? "lint"}\` is not available on the host. The edit was kept.`
          : lintOutputLooksLikeMissingDeps(lint.output)
            ? "Lint skipped: workspace dependencies are not installed (`npm install`). The edit was kept."
            : `Lint (not reverted):\n${lint.output}`;
      next = { ...next, output: next.output ? `${next.output}\n\n${extra}` : extra };
    }
  }
  return svc.appendPostToolUseHooks(session, req, next, opts);
}

export async function runPreToolUseHooks(
  svc: SessionInternals,
  session: AgentSession,
  name: string,
): Promise<ToolResult | undefined> {
  const hooks = hooksForTool(await loadRepoHooks(svc.workspaceRoot(session)), "PreToolUse", name);
  for (const hook of hooks) {
    const ran = await runRepoHook(svc.workspaceRoot(session), hook);
    if (ran.ran && !ran.ok) {
      return {
        ok: false,
        output: `Harness blocked ${name}: PreToolUse hook failed.\n${ran.output}`,
      };
    }
  }
  return undefined;
}

export async function appendPostToolUseHooks(
  svc: SessionInternals,
  session: AgentSession,
  req: ToolRequest,
  result: ToolResult,
  opts?: { ignoreAllowlist?: boolean },
): Promise<ToolResult> {
  if (opts?.ignoreAllowlist || !result.ok) return result;
  const hooks = hooksForTool(
    await loadRepoHooks(svc.workspaceRoot(session)),
    "PostToolUse",
    req.name,
  );
  let output = result.output;
  for (const hook of hooks) {
    const ran = await runRepoHook(svc.workspaceRoot(session), hook);
    if (!ran.ran) continue;
    const extra = ran.ok
      ? `PostToolUse:\n${ran.output}`
      : `PostToolUse (not reverted):\n${ran.output}`;
    output = output ? `${output}\n\n${extra}` : extra;
  }
  return output === result.output ? result : { ...result, output };
}

export async function runStopHooks(svc: SessionInternals, session: AgentSession): Promise<void> {
  if (session.offline) return;
  const hooks = (await loadRepoHooks(svc.workspaceRoot(session))).Stop;
  for (const hook of hooks) {
    const ran = await runRepoHook(svc.workspaceRoot(session), hook);
    if (ran.ran && !ran.ok) {
      await svc.traces.write({
        t: now(),
        kind: "blocked",
        level: "warn",
        sessionId: session.id,
        name: "Stop",
        ok: false,
        detail: ran.output.slice(0, 2000),
      });
    }
  }
}

export async function applyReviewVerdict(
  svc: SessionInternals,
  sessionId: string,
  session: AgentSession,
): Promise<void> {
  if (!isReviewSession(session) || session.needsHuman) return;
  if (!shouldApplyReviewVerdict(session.messages)) return;
  const verdict = parseReviewSessionVerdict(session.messages);
  const uninspectedPass = reviewPassNeedsInspect(session.messages);
  if (isCleanPass(verdict) && !uninspectedPass) return;
  const message = uninspectedPass ? REVIEW_PASS_NEEDS_INSPECT : formatVerdictFailure(verdict);
  await svc.traces.write({
    t: now(),
    kind: "blocked",
    level: "warn",
    sessionId,
    name: verdict ? "review" : "verdict",
    ok: false,
    detail: message,
  });
  await svc.store.mutateSession(sessionId, (current) => {
    current.needsHuman = message;
  });
  const updated = await svc.get(sessionId);
  if (updated && svc.peerHandoffs.has(sessionId)) {
    await svc
      .deliverPeerHandoff(sessionId, updated, {
        kind: "needs_you",
        detail: message,
      })
      .catch(() => undefined);
  } else if (session.projectId) {
    await svc.projects?.relayMemberNeedsHuman(sessionId, message).catch(() => undefined);
  }
}

export async function applyGenerationQuality(
  svc: SessionInternals,
  sessionId: string,
  session: AgentSession,
): Promise<void> {
  if (!isCanvasSession(session) || session.needsHuman) return;
  const canvas = (await svc.design.readCanvas(sessionId).catch(() => ({ html: null }))).html;
  const isGame = isGameSession(session);
  const kind = isGame ? "game" : isAssetSession(session) ? "asset" : "design";
  // Games read index.html plus game.js, and the latest playtest gates runtime errors.
  const html = isGame ? await svc.gameSource(sessionId, canvas) : canvas;
  const message = generationQualityNeedsHuman({
    kind,
    html,
    assetSlugs: (session.assetRefs ?? []).map((row) => row.slug),
    playtest: isGame ? latestGamePlaytest(session.messages) : undefined,
  });
  if (!message) return;
  await svc.traces.write({
    t: now(),
    kind: "blocked",
    level: "warn",
    sessionId,
    name: "generation",
    ok: false,
    detail: message,
  });
  await svc.store.mutateSession(sessionId, (current) => {
    current.needsHuman = message;
  });
  const updated = await svc.get(sessionId);
  if (updated && svc.peerHandoffs.has(sessionId)) {
    await svc
      .deliverPeerHandoff(sessionId, updated, {
        kind: "needs_you",
        detail: message,
      })
      .catch(() => undefined);
  } else if (session.projectId) {
    await svc.projects?.relayMemberNeedsHuman(sessionId, message).catch(() => undefined);
  }
}

export async function applyDesignAdherence(
  svc: SessionInternals,
  sessionId: string,
  session: AgentSession,
): Promise<void> {
  if (!isDesignSession(session) || session.needsHuman) return;
  const html = (await svc.design.readCanvas(sessionId).catch(() => ({ html: null }))).html;
  if (!(await svc.leftoverAdherenceNudge(session, html))) return;
  const message = DESIGN_ADHERENCE_NEEDS_HUMAN;
  await svc.traces.write({
    t: now(),
    kind: "blocked",
    level: "warn",
    sessionId,
    name: "adherence",
    ok: false,
    detail: message,
  });
  await svc.store.mutateSession(sessionId, (current) => {
    current.needsHuman = message;
  });
  const updated = await svc.get(sessionId);
  if (updated && svc.peerHandoffs.has(sessionId)) {
    await svc
      .deliverPeerHandoff(sessionId, updated, {
        kind: "needs_you",
        detail: message,
      })
      .catch(() => undefined);
  } else if (session.projectId) {
    await svc.projects?.relayMemberNeedsHuman(sessionId, message).catch(() => undefined);
  }
}

export async function applyStudioFollowUp(
  svc: SessionInternals,
  sessionId: string,
  session: AgentSession,
): Promise<void> {
  if (!isCanvasSession(session) || session.needsHuman) return;
  const html = (await svc.design.readCanvas(sessionId).catch(() => ({ html: null }))).html;
  const userText = turnUserPrompt(session.messages);
  const turnStartHtml = svc.studioTurnStart.get(sessionId);
  const message = isGameSession(session)
    ? (gameFollowUpNeedsHuman(userText, html) ??
      gameIterateUnchangedNeedsHuman({ userText, html, turnStartHtml }))
    : isAssetSession(session)
      ? assetIterateUnchangedNeedsHuman({ userText, html, turnStartHtml })
      : designIterateUnchangedNeedsHuman({ userText, html, turnStartHtml });
  if (!message) return;
  await svc.traces.write({
    t: now(),
    kind: "blocked",
    level: "warn",
    sessionId,
    name: "follow_up",
    ok: false,
    detail: message,
  });
  await svc.store.mutateSession(sessionId, (current) => {
    current.needsHuman = message;
  });
  const updated = await svc.get(sessionId);
  if (updated && svc.peerHandoffs.has(sessionId)) {
    await svc
      .deliverPeerHandoff(sessionId, updated, {
        kind: "needs_you",
        detail: message,
      })
      .catch(() => undefined);
  } else if (session.projectId) {
    await svc.projects?.relayMemberNeedsHuman(sessionId, message).catch(() => undefined);
  }
}

export async function applyCodingVerify(
  svc: SessionInternals,
  sessionId: string,
  session: AgentSession,
): Promise<void> {
  if (!isCodingLoopSession(session) || session.needsHuman) return;
  const message = codingTurnNeedsHuman(session.messages, await svc.codingVerifyOptions(session));
  if (!message) return;
  await svc.traces.write({
    t: now(),
    kind: "blocked",
    level: "warn",
    sessionId,
    name: "verify",
    ok: false,
    detail: message,
  });
  // A sample run that misses is not a question for a person: its chat offers another model.
  if (isSampleSession(session)) return;
  await svc.store.mutateSession(sessionId, (current) => {
    current.needsHuman = message;
  });
  const updated = await svc.get(sessionId);
  if (updated && svc.peerHandoffs.has(sessionId)) {
    await svc
      .deliverPeerHandoff(sessionId, updated, {
        kind: "needs_you",
        detail: message,
      })
      .catch(() => undefined);
  } else if (session.projectId) {
    await svc.projects?.relayMemberNeedsHuman(sessionId, message).catch(() => undefined);
  }
}
