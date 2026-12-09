import type { AgentSession, LinkedRepo, LocusConfig } from "@locus/shared";
import { api } from "@/lib/api";
import { loadLastAgent, resolveAgentDefaults, saveLastAgent } from "@/lib/lastAgent";

/**
 * Start a Host coding agent on a linked repo (it clones into a private folder on
 * this machine). Used when Docker is down and the person picks "Use Host instead".
 */
export async function startHostRepoAgent(input: {
  config: LocusConfig;
  repo?: LinkedRepo;
  title?: string;
  prompt?: string;
  providerId?: string;
  model?: string;
}): Promise<AgentSession> {
  const defaults = resolveAgentDefaults(input.config, "ubuntu", loadLastAgent());
  const providerId = input.providerId || defaults.providerId;
  const model = input.model || defaults.model;
  const session = await api.createSession({
    ...(input.title ? { title: input.title } : {}),
    os: "ubuntu",
    templateId:
      defaults.templateId ||
      input.config.templates.find((row) => row.os === "ubuntu")?.id ||
      "host",
    runtime: "host",
    providerId,
    model,
    startVm: false,
    vision: "off",
    ...(input.prompt?.trim() ? { prompt: input.prompt.trim() } : {}),
    ...(input.repo ? { repoId: input.repo.id, repo: input.repo.checkout } : {}),
  });
  saveLastAgent({ os: "ubuntu", runtime: "host", providerId, model });
  return session;
}

export const QUICK_CHAT_TITLE = "Quick chat";

/**
 * Quick chat from the tray or the global shortcut: a Host agent with no repo and no
 * folder, so the control plane gives it a private folder under LOCUS_HOME.
 * With a prompt, the first turn starts right away; without one, it opens blank.
 */
export async function startQuickChat(input: {
  config: LocusConfig;
  prompt?: string;
}): Promise<AgentSession> {
  const prompt = input.prompt?.trim();
  return startHostRepoAgent({
    config: input.config,
    ...(prompt ? { prompt } : { title: QUICK_CHAT_TITLE }),
  });
}
