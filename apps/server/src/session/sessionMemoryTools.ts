/**
 * Skills, plugins, MCP servers, themes, and memory: the self-management tools an agent calls, and the memory and Brain context added to its prompt.
 */
import { randomUUID } from "node:crypto";
import type { AgentSession, LocusConfig } from "@locus/shared";
import {
  wrapHostileToolOutput,
  MCP_LIST_TOOLS_NAME,
  MCP_GET_TOOL_INFO_NAME,
  MCP_CALL_NAME,
  MCP_CODE_NAME,
  parseMcpCallArguments,
  formatSkillPrompt,
  mergeSkills,
  enabledSkills,
  skillSlashName,
  BUILTIN_SLASH_NAMES,
  automationAllowsMcpTool,
  automationAllowsPlugin,
  applyPluginManageAction,
  pluginExtraTools,
  MANAGE_INTEGRATION_PLUGIN_TOOL,
  MANAGE_THEME_TOOL,
  MANAGE_SKILL_TOOL,
  MANAGE_MCP_SERVER_TOOL,
  applySkillManageAction,
  applyMcpServerManageAction,
  DEFAULT_THEME,
  isThemeId,
  applyThemeToolAction,
  normalizeThemePreferences,
  selectFixedTheme,
  type ExtraToolDef,
} from "@locus/shared";
import { type ToolResult } from "@locus/guest-agent";
import { draftBrainIssueBrief } from "../brain/issueBrief.js";
import {
  loadWorkspaceMemories,
  loadWorkspaceMemoryRows,
  saveWorkspaceMemories,
} from "../workspace/workspaceMeta.js";
import { runMcpCode } from "../integrations/mcpCode.js";
import { auditConfigChanges } from "../core/auditLog.js";
import {
  applyRemember,
  formatAutomationMemoryPrompt,
  mergeMemoryPrompts,
  sessionOffersRemember,
  sessionOffersBrain,
  looksLikeRememberedSecret,
  WORKSPACE_REMEMBER_HINT,
  BRAIN_REMEMBER_HINT,
} from "@locus/shared";
import { now, type SessionInternals } from "./sessionInternals.js";

export async function executeReadSkill(
  svc: SessionInternals,
  session: AgentSession,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  const raw = typeof args.name === "string" ? args.name : "";
  const name = skillSlashName(raw) ?? raw.trim().toLowerCase();
  const config = await svc.store.loadConfig();
  const skills = mergeSkills(config.skills, await svc.repoSkills(session));
  const skill = enabledSkills(skills).find((row) => skillSlashName(row.name) === name);
  if (!skill) {
    const available =
      enabledSkills(skills)
        .map((row) => row.name)
        .join(", ") || "(none)";
    return { ok: false, output: `Unknown skill "${raw || name}". Available: ${available}` };
  }
  return { ok: true, output: formatSkillPrompt(skill) };
}

export function pluginPromptTools(
  svc: SessionInternals,
  session: AgentSession,
  config: LocusConfig,
): ExtraToolDef[] {
  const extras: ExtraToolDef[] = [];
  const allow = (name: string) => {
    if (!automationAllowsPlugin(session, name)) return false;
    if (session.allowedTools?.length && !session.allowedTools.includes(name)) return false;
    return true;
  };
  if (!svc.inSubagent.has(session.id) && allow(MANAGE_INTEGRATION_PLUGIN_TOOL.name)) {
    extras.push(MANAGE_INTEGRATION_PLUGIN_TOOL);
  }
  // Restyling the app is an interactive request; automations and subagents never get it.
  if (!svc.inSubagent.has(session.id) && !session.automationId && allow(MANAGE_THEME_TOOL.name)) {
    extras.push(MANAGE_THEME_TOOL);
  }
  // Saving skills and MCP servers is an operator request in chat, never an automation's.
  if (!svc.inSubagent.has(session.id) && !session.automationId) {
    if (allow(MANAGE_SKILL_TOOL.name)) extras.push(MANAGE_SKILL_TOOL);
    if (allow(MANAGE_MCP_SERVER_TOOL.name)) extras.push(MANAGE_MCP_SERVER_TOOL);
  }
  for (const tool of pluginExtraTools(config.integrationPlugins)) {
    if (allow(tool.name)) extras.push(tool);
  }
  return extras;
}

export async function executeManagePlugin(
  svc: SessionInternals,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  const config = await svc.store.loadConfig();
  const result = applyPluginManageAction(config.integrationPlugins ?? [], args, () => randomUUID());
  if (result.ok) {
    await svc.store.saveConfig({ ...config, integrationPlugins: result.plugins });
  }
  return { ok: result.ok, output: result.output };
}

/** manage_skill: edit saved skills in config. */
export async function executeManageSkill(
  svc: SessionInternals,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  const config = await svc.store.loadConfig();
  const result = applySkillManageAction(
    config.skills ?? [],
    args,
    () => randomUUID(),
    BUILTIN_SLASH_NAMES,
  );
  if (result.ok && args.action !== "list") {
    await svc.store.saveConfig({ ...config, skills: result.skills });
  }
  return { ok: result.ok, output: result.output };
}

/** manage_mcp_server: edit MCP servers in config, then reconnect the pool. */
export async function executeManageMcpServer(
  svc: SessionInternals,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  const config = await svc.store.loadConfig();
  const result = applyMcpServerManageAction(config.mcpServers ?? [], args, () => randomUUID());
  if (!result.ok || args.action === "list") return { ok: result.ok, output: result.output };
  const next = { ...config, mcpServers: result.servers };
  await svc.store.saveConfig(next);
  for (const change of auditConfigChanges(config, next, "agent")) svc.audit.record(change);
  try {
    await svc.refreshMcp();
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return { ok: true, output: `${result.output} Saved, but reconnecting failed: ${reason}` };
  }
  return { ok: true, output: result.output };
}

/** manage_theme: edit generated themes in config and push the change to open windows. */
export async function executeManageTheme(
  svc: SessionInternals,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  const config = await svc.store.loadConfig();
  const result = applyThemeToolAction(config.customThemes ?? [], args);
  if (!result.ok) return { ok: false, output: result.output };
  const listed = args.action === "list" || args.action === "explain" || args.action === "export";
  if (!listed) {
    let theme = result.theme ?? config.theme;
    // Deleting the active theme falls back to the default.
    if (!result.theme && !isThemeId(theme) && !result.themes.some((t) => t.id === theme)) {
      theme = DEFAULT_THEME;
    }
    const next = result.theme ? selectFixedTheme(config, theme) : { ...config, theme };
    next.customThemes = result.themes;
    next.themePreferences = normalizeThemePreferences(next.themePreferences, result.themes);
    await svc.store.saveConfig(next);
    svc.hub.broadcast({
      type: "theme.updated",
      theme,
      customThemes: result.themes,
      themePreferences: next.themePreferences ?? null,
    });
  }
  return { ok: true, output: result.output };
}

export async function executeMcpMeta(
  svc: SessionInternals,
  session: AgentSession,
  req: { name: string; args: Record<string, unknown> },
  fence = true,
): Promise<ToolResult> {
  const fenceHostile = (name: string, output: string) =>
    fence ? wrapHostileToolOutput(name, output) : output;
  const sessionId = session.id;
  if (req.name === MCP_LIST_TOOLS_NAME) {
    const server = typeof req.args.server === "string" ? req.args.server : undefined;
    return { ok: true, output: svc.mcp.listCatalog(sessionId, server) };
  }
  if (req.name === MCP_GET_TOOL_INFO_NAME) {
    const server = typeof req.args.server === "string" ? req.args.server : "";
    const tool = typeof req.args.tool === "string" ? req.args.tool : "";
    if (!server || !tool) return { ok: false, output: "server and tool are required" };
    return { ok: true, output: svc.mcp.getToolInfo(sessionId, server, tool) };
  }
  if (req.name === MCP_CALL_NAME) {
    const server = typeof req.args.server === "string" ? req.args.server : "";
    const tool = typeof req.args.tool === "string" ? req.args.tool : "";
    if (!server || !tool) return { ok: false, output: "server and tool are required" };
    const fn = svc.mcp.resolveFunctionName(sessionId, server, tool);
    if (!automationAllowsMcpTool(session, fn)) {
      throw new Error(`Tool ${fn} is not allowed for this automation`);
    }
    const args = parseMcpCallArguments(req.args.args);
    const result = await svc.mcp.callNative(sessionId, server, tool, args);
    return { ...result, output: fenceHostile(fn ?? req.name, result.output) };
  }
  if (req.name === MCP_CODE_NAME) {
    const code = typeof req.args.code === "string" ? req.args.code : "";
    const result = await runMcpCode({
      code,
      workspaceRoot: svc.workspaceRoot(session),
      callTool: async (server, tool, args) => {
        const fn = svc.mcp.resolveFunctionName(sessionId, server, tool);
        if (!automationAllowsMcpTool(session, fn)) {
          return { ok: false, output: `Tool ${fn} is not allowed for this automation` };
        }
        return svc.mcp.callNative(sessionId, server, tool, args);
      },
    });
    return { ...result, output: fenceHostile(req.name, result.output) };
  }
  return { ok: false, output: `Unknown MCP meta tool: ${req.name}` };
}

export async function sessionMemoryPrompt(
  svc: SessionInternals,
  session: AgentSession,
): Promise<string> {
  if (session.chatLibrary?.temporary) return "";
  const workspace = await loadWorkspaceMemories(svc.repoContextRoot(session), session.repo?.url);
  if (session.persistMemory && session.automationId) {
    const item = (await svc.store.loadAutomations()).find((row) => row.id === session.automationId);
    if (item?.persistMemory) {
      return mergeMemoryPrompts(workspace, formatAutomationMemoryPrompt(item.memories ?? []));
    }
  }
  if (!sessionOffersRemember(session)) return workspace;
  const hint = svc.brain ? BRAIN_REMEMBER_HINT : WORKSPACE_REMEMBER_HINT;
  return mergeMemoryPrompts(
    workspace,
    workspace ? hint : `No saved facts from this workspace yet.\n${hint}`,
  );
}

export async function executeRemember(
  svc: SessionInternals,
  sessionId: string,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  const session = await svc.require(sessionId);
  if (session.persistMemory && session.automationId) {
    let output = "";
    let enabled = false;
    const updated = await svc.store.mutateAutomation(session.automationId, (item) => {
      if (!item.persistMemory) return;
      enabled = true;
      const next = applyRemember(item.memories ?? [], args, {
        id: randomUUID(),
        repo: session.repo?.url,
        createdAt: now(),
        runId: session.automationRunId,
      });
      item.memories = next.memories.length ? next.memories : undefined;
      output = next.output;
    });
    if (!updated) return { ok: false, output: "Automation not found." };
    if (!enabled) return { ok: false, output: "Memory is off for this automation." };
    svc.hub.broadcast({ type: "automation.updated", automation: updated });
    svc.funnelRememberToBrain(session, args);
    return { ok: true, output };
  }
  if (!sessionOffersRemember(session)) {
    return { ok: false, output: "Memory is off for this session." };
  }
  const action = typeof args.action === "string" ? args.action.trim().toLowerCase() : "list";
  const text = typeof args.text === "string" ? args.text : "";
  // Coding-loop remember adds go to the brain only. list/forget/clear still edit
  // the workspace override list (.locus/memories.json) via Settings/CLI.
  if (action === "add") {
    if (!svc.brain) return { ok: false, output: "Brain is not available." };
    if (!text.trim()) return { ok: false, output: "text is required to remember." };
    const result = await svc.brain.remember({
      text,
      repo: await svc.brainScope(session),
      sessionId: session.id,
      actor: "session",
    });
    return { ok: result.ok, output: result.output };
  }
  const root = svc.workspaceRoot(session);
  if (!root) return { ok: false, output: "No workspace to store facts in." };
  const next = applyRemember(await loadWorkspaceMemoryRows(root), args, {
    id: randomUUID(),
    repo: session.repo?.url,
    createdAt: now(),
  });
  await saveWorkspaceMemories(root, next.memories);
  return { ok: true, output: next.output };
}

export function funnelRememberToBrain(
  svc: SessionInternals,
  session: AgentSession,
  args: Record<string, unknown>,
): void {
  if (!svc.brain) return;
  const action = typeof args.action === "string" ? args.action.trim().toLowerCase() : "list";
  const text = typeof args.text === "string" ? args.text : "";
  if (action !== "add" || !text.trim() || looksLikeRememberedSecret(text)) return;
  void svc
    .brainScope(session)
    .then((repo) => svc.brain?.remember({ text, repo, sessionId: session.id, actor: "session" }))
    .catch(() => undefined);
}

export async function prepareBrainBrief(
  svc: SessionInternals,
  sessionId: string,
  args: Record<string, unknown>,
): Promise<{ ok: true; args: Record<string, unknown> } | { ok: false; output: string }> {
  if (!svc.brain) return { ok: false, output: "Brain is not available." };
  const config = await svc.store.loadConfig();
  const session = await svc.get(sessionId);
  const draft = await draftBrainIssueBrief({
    doc: await svc.brain.get(),
    issue: typeof args.issue === "string" ? args.issue : "",
    target: typeof args.target === "string" ? args.target : undefined,
    title: typeof args.title === "string" ? args.title : undefined,
    summary: typeof args.summary === "string" ? args.summary : undefined,
    body: typeof args.body === "string" ? args.body : undefined,
    integrations: config.integrations,
    client: svc.integrations,
  });
  if (!draft.ok) return draft;
  if (!sessionOffersBrain(session ?? { kind: "agent" })) {
    return { ok: false, output: "Brain tools are not available in this session." };
  }
  return {
    ok: true,
    args: {
      ...args,
      issue: draft.issue,
      target: draft.target,
      ...(draft.title ? { title: draft.title } : {}),
      body: draft.body,
    },
  };
}
