import {
  formatSlackApprovalValue,
  slackApprovalActionId,
  slackCanApproveTool,
  parseSlackApprovalValue,
  DEFAULT_DOCKER_IMAGE,
  formatSlackExcerpt,
  formatSlackRunPrompt,
  resolveSlackRunRepo,
  isSlackChannelMessage,
  isSlackPrivateFileUrl,
  isSlackStopText,
  messagesSinceTs,
  recipeById,
  resolveSlackRunProvider,
  rewriteSlackMessageMedia,
  slackBotReady,
  slackChannelAllowed,
  slackClientReady,
  slackThreadTs,
  isSlackReviewerActionId,
  type SlackReviewerActionEvent,
  type SlackReviewerSlashEvent,
  type IntegrationAccount,
  type SlackPostAs,
  type SlackPostMetadata,
  type SlackConversation,
  type SlackMember,
  type SlackEmojiMap,
  type SlackGifSearch,
  type SlackMessage,
  type SlackSearchHit,
  type SlackActivityItem,
  type SlackRunInput,
  type SlackStatus,
  type BrainCorpusRow,
} from "@locus/shared";
import type { Hub } from "../core/hub.js";
import type { SessionService } from "../session/sessions.js";
import type { BrainService } from "../brain/brain.js";
import { SlackApi, type SlackTokenProbe } from "./slackApi.js";
import { SlackCache } from "./slackCache.js";
import { SlackSocket, type SlackSocketConnect, type SlackSocketEnvelope } from "./slackSocket.js";
import type { JsonStore } from "../core/store.js";

const USERS_TTL_MS = 15 * 60_000;

export class SlackGateway {
  private readonly api: SlackApi;
  private readonly cache: SlackCache;
  private socket: SlackSocket | undefined;
  private pollTimer: ReturnType<typeof setInterval> | undefined;
  private watching: { channelId: string; oldest?: string } | undefined;
  private lastStatus: SlackStatus = { connected: false, socket: "down", canPostAsBot: false };
  private conversationRefresh: Promise<void> | undefined;
  private emojiRefresh: Promise<void> | undefined;
  /** `users.list` per team, kept for `USERS_TTL_MS`: pickers only, so a short in-memory cache is enough. */
  private users = new Map<string, { at: number; rows: SlackMember[] }>();
  private readonly historyRefresh = new Map<string, Promise<void>>();
  private readonly messageListeners = new Set<(event: SlackMessageEvent) => void>();
  private readonly reviewerActionListeners = new Set<(event: SlackReviewerActionEvent) => void>();
  private readonly reviewerSlashListeners = new Set<(event: SlackReviewerSlashEvent) => void>();
  private readonly appHomeListeners = new Set<(userId: string) => void>();

  constructor(
    private readonly store: JsonStore,
    private readonly sessions: SessionService,
    private readonly hub?: Hub,
    private readonly fetchFn: typeof fetch = fetch,
    private readonly connectFn?: SlackSocketConnect,
    private readonly brain?: BrainService,
  ) {
    this.api = new SlackApi(fetchFn);
    this.cache = new SlackCache(store.dataDir);
  }

  status(): SlackStatus {
    return this.lastStatus;
  }

  async corpusRows(): Promise<BrainCorpusRow[]> {
    const account = await this.account();
    if (!account) return [];
    const teamId = account.teamId || "default";
    const convos = await this.cache.loadConversations(teamId);
    const at = new Date().toISOString();
    const out: BrainCorpusRow[] = [];
    for (const convo of convos.rows.slice(0, 40)) {
      const messages = await this.cache.loadMessages(teamId, convo.id);
      for (const msg of messages.rows.slice(-20)) {
        const text = msg.text?.trim();
        if (!text) continue;
        out.push({
          id: `slack:${teamId}:${convo.id}:${msg.ts}`,
          text: `${convo.name ?? convo.id}: ${text}`.slice(0, 800),
          source: `slack:${convo.id}`,
          createdAt: at,
        });
      }
    }
    return out.slice(0, 200);
  }

  async start(): Promise<void> {
    const account = await this.account();
    if (!account || !slackClientReady(account)) {
      this.socket?.stop();
      this.socket = undefined;
      this.lastStatus = { connected: false, socket: "down", canPostAsBot: false };
      this.broadcastStatus();
      return;
    }
    if (this.socket && this.lastStatus.connected && this.lastStatus.socket === "up") return;
    this.lastStatus = {
      connected: true,
      teamId: account.teamId,
      teamName: account.teamName,
      userId: account.userId,
      userName: account.userName,
      socket: "down",
      canPostAsBot: slackBotReady(account),
    };
    try {
      const avatarUrl = await this.api.viewerAvatar(account);
      if (avatarUrl) this.lastStatus = { ...this.lastStatus, avatarUrl };
    } catch {
      /* profile photo is optional */
    }
    this.broadcastStatus();
    const appToken = account.appToken?.trim();
    if (!appToken) return;
    this.socket?.stop();
    this.socket = new SlackSocket(this.fetchFn, this.connectFn);
    try {
      await this.socket.start(appToken, (envelope) => {
        void this.onEnvelope(envelope);
      });
      this.lastStatus = { ...this.lastStatus, socket: "up" };
      this.broadcastStatus();
    } catch {
      this.socket?.stop();
      this.socket = undefined;
      this.lastStatus = { ...this.lastStatus, socket: "down" };
      this.broadcastStatus();
    }
  }

  stop(): void {
    this.socket?.stop();
    this.socket = undefined;
    this.unwatch();
  }

  async restart(): Promise<void> {
    this.stop();
    await this.start();
  }

  async listConversations(force = false): Promise<SlackConversation[]> {
    const account = await this.requireClient();
    const teamId = account.teamId || "default";
    const cached = await this.cache.loadConversations(teamId);
    const allow = account.allowedSlackChannelIds;
    const visible = (rows: SlackConversation[]) =>
      allow?.length ? rows.filter((row) => allow.includes(row.id)) : rows;
    if (!force && cached.rows.length) {
      if (cached.stale) this.scheduleConversationRefresh(account);
      return visible(cached.rows);
    }
    return visible(await this.refreshConversations(account));
  }

  async setStarred(channelId: string, starred: boolean): Promise<SlackConversation[]> {
    const account = await this.requireClient();
    const teamId = account.teamId || "default";
    const ids = new Set(await this.cache.loadStars(teamId));
    if (starred) ids.add(channelId);
    else ids.delete(channelId);
    await this.cache.saveStars(teamId, [...ids]);
    const cached = await this.cache.loadConversations(teamId);
    const rows = this.cache.applyStars(cached.rows, [...ids]);
    await this.cache.saveConversations(teamId, rows);
    return rows;
  }

  async listUsers(force = false): Promise<SlackMember[]> {
    const account = await this.requireClient();
    const teamId = account.teamId || "default";
    const cached = this.users.get(teamId);
    if (!force && cached && Date.now() - cached.at < USERS_TTL_MS) return cached.rows;
    const rows = await this.api.listUsers(account);
    this.users.set(teamId, { at: Date.now(), rows });
    return rows;
  }

  async listEmoji(force = false): Promise<SlackEmojiMap> {
    const account = await this.requireClient();
    const teamId = account.teamId || "default";
    const cached = await this.cache.loadEmoji(teamId);
    if (!force && Object.keys(cached.map).length) {
      if (cached.stale) this.scheduleEmojiRefresh(account);
      return cached.map;
    }
    if (!force && !cached.stale) return cached.map;
    const map = await this.api.listEmoji(account);
    await this.cache.saveEmoji(teamId, map);
    return map;
  }

  async history(
    channelId: string,
    opts: { oldest?: string; latest?: string } = {},
  ): Promise<SlackMessage[]> {
    const account = await this.requireClient();
    this.assertChannelAllowed(account, channelId);
    const teamId = account.teamId || "default";
    const cached = await this.cache.loadMessages(teamId, channelId);
    if (!opts.oldest && !opts.latest && cached.rows.length) {
      this.watch(channelId, cached.rows.at(-1)?.ts);
      if (cached.stale) this.scheduleHistoryRefresh(account, channelId);
      return cached.rows.map(rewriteSlackMessageMedia);
    }
    const rows = await this.api.history(account, channelId, opts);
    const merged = this.cache.mergeMessages(cached.rows, rows);
    await this.cache.saveMessages(teamId, channelId, merged);
    this.watch(channelId, merged.at(-1)?.ts);
    return merged.map(rewriteSlackMessageMedia);
  }

  /** History without taking over the UI-open channel watch. */
  async peekHistory(
    channelId: string,
    opts: { oldest?: string; latest?: string } = {},
  ): Promise<SlackMessage[]> {
    const account = await this.requireClient();
    this.assertChannelAllowed(account, channelId);
    const rows = await this.api.history(account, channelId, opts);
    return rows.map(rewriteSlackMessageMedia);
  }

  /**
   * For the reviewer health check: the user and (when stored) bot token's scopes and channel
   * membership. Empty when Slack isn't signed in. Never throws.
   */
  async reviewerProbe(
    channelId: string,
  ): Promise<{ user?: SlackTokenProbe; bot?: SlackTokenProbe }> {
    const account = await this.account();
    if (!account) return {};
    const [user, bot] = await Promise.all([
      this.api.probeChannel(account, channelId, "user"),
      slackBotReady(account) ? this.api.probeChannel(account, channelId, "bot") : undefined,
    ]);
    return { user, ...(bot ? { bot } : {}) };
  }

  async replies(channelId: string, ts: string): Promise<SlackMessage[]> {
    const account = await this.requireClient();
    this.assertChannelAllowed(account, channelId);
    return (await this.api.replies(account, channelId, ts)).map(rewriteSlackMessageMedia);
  }

  async search(query: string): Promise<SlackSearchHit[]> {
    const account = await this.requireClient();
    const hits = await this.api.searchMessages(account, query);
    const allow = account.allowedSlackChannelIds;
    return allow?.length ? hits.filter((row) => allow.includes(row.channelId)) : hits;
  }

  async activity(): Promise<SlackActivityItem[]> {
    const account = await this.requireClient();
    const rows = await this.api.listActivity(account);
    const allow = account.allowedSlackChannelIds;
    return allow?.length ? rows.filter((row) => allow.includes(row.channelId)) : rows;
  }

  async notifyApproval(sessionId: string, toolName: string, callId: string): Promise<void> {
    if (!slackCanApproveTool(toolName)) return;
    const session = await this.sessions.get(sessionId);
    if (!session) return;
    const channelId = session.slack?.channelId;
    if (!channelId) return;
    const value = formatSlackApprovalValue(sessionId, callId);
    await this.post(
      channelId,
      `Locus needs you: approve \`${toolName}\` in this thread. git_push still stays in Locus.`,
      session.slack?.threadTs,
      undefined,
      "bot",
      false,
      [
        {
          type: "actions",
          elements: [
            {
              type: "button",
              text: { type: "plain_text", text: "Approve" },
              action_id: slackApprovalActionId("approved"),
              value,
              style: "primary",
            },
            {
              type: "button",
              text: { type: "plain_text", text: "Deny" },
              action_id: slackApprovalActionId("denied"),
              value,
              style: "danger",
            },
          ],
        },
      ],
    );
  }

  async post(
    channelId: string,
    text: string,
    threadTs?: string,
    gif?: { url: string; title?: string },
    as?: SlackPostAs,
    replyBroadcast?: boolean,
    blocks?: unknown[],
    metadata?: SlackPostMetadata,
  ): Promise<SlackMessage> {
    const account = await this.requireClient();
    this.assertChannelAllowed(account, channelId);
    const message = await this.api.postMessage(account, {
      channel: channelId,
      text,
      threadTs,
      gif,
      as,
      replyBroadcast: Boolean(threadTs && replyBroadcast),
      blocks,
      metadata,
    });
    const teamId = account.teamId || "default";
    const cached = await this.cache.loadMessages(teamId, channelId);
    const merged = this.cache.mergeMessages(cached.rows, [message]);
    await this.cache.saveMessages(teamId, channelId, merged);
    const visible = rewriteSlackMessageMedia(message);
    this.hub?.broadcast({ type: "slack.message", message: visible });
    return visible;
  }

  async upload(
    channelId: string,
    input: {
      filename: string;
      bytes: Uint8Array;
      mime?: string;
      comment?: string;
      threadTs?: string;
      as?: SlackPostAs;
    },
  ): Promise<SlackMessage> {
    const account = await this.requireClient();
    this.assertChannelAllowed(account, channelId);
    const message = await this.api.uploadFile(account, {
      channel: channelId,
      filename: input.filename,
      bytes: input.bytes,
      mime: input.mime,
      comment: input.comment,
      threadTs: input.threadTs,
      as: input.as,
    });
    const teamId = account.teamId || "default";
    const cached = await this.cache.loadMessages(teamId, channelId);
    const merged = this.cache.mergeMessages(cached.rows, [message]);
    await this.cache.saveMessages(teamId, channelId, merged);
    const visible = rewriteSlackMessageMedia(message);
    this.hub?.broadcast({ type: "slack.message", message: visible });
    return visible;
  }

  async react(
    channelId: string,
    ts: string,
    name: string,
    opts: { remove?: boolean; threadTs?: string } = {},
  ): Promise<SlackMessage> {
    const account = await this.requireClient();
    this.assertChannelAllowed(account, channelId);
    const message = await this.api.react(account, {
      channel: channelId,
      ts,
      name,
      remove: opts.remove,
      threadTs: opts.threadTs,
    });
    const teamId = account.teamId || "default";
    const cached = await this.cache.loadMessages(teamId, channelId);
    const merged = this.cache.mergeMessages(cached.rows, [message]);
    await this.cache.saveMessages(teamId, channelId, merged);
    const visible = rewriteSlackMessageMedia(message);
    this.hub?.broadcast({ type: "slack.message", message: visible });
    return visible;
  }

  async markRead(channelId: string, ts?: string): Promise<SlackConversation[]> {
    const account = await this.requireClient();
    this.assertChannelAllowed(account, channelId);
    await this.api.markRead(account, channelId, ts);
    const teamId = account.teamId || "default";
    const cached = await this.cache.loadConversations(teamId);
    const stars = await this.cache.loadStars(teamId);
    const base = cached.rows.length ? cached.rows : await this.api.listConversations(account);
    const rows = this.cache.applyStars(
      base.map((row) => (row.id === channelId ? { ...row, unread: false } : row)),
      stars,
    );
    await this.cache.saveConversations(teamId, rows);
    const updated = rows.find((row) => row.id === channelId);
    if (updated) this.hub?.broadcast({ type: "slack.channel", conversation: updated });
    return rows;
  }

  async update(
    channelId: string,
    ts: string,
    text: string,
    as?: SlackPostAs,
  ): Promise<SlackMessage> {
    const account = await this.requireClient();
    this.assertChannelAllowed(account, channelId);
    const message = await this.api.updateMessage(account, { channel: channelId, ts, text, as });
    const teamId = account.teamId || "default";
    const cached = await this.cache.loadMessages(teamId, channelId);
    const merged = this.cache.mergeMessages(cached.rows, [message]);
    await this.cache.saveMessages(teamId, channelId, merged);
    const visible = rewriteSlackMessageMedia(message);
    this.hub?.broadcast({ type: "slack.message", message: visible });
    return visible;
  }

  async deleteMessage(channelId: string, ts: string, as?: SlackPostAs): Promise<SlackMessage> {
    const account = await this.requireClient();
    this.assertChannelAllowed(account, channelId);
    const message = await this.api.deleteMessage(account, { channel: channelId, ts, as });
    const teamId = account.teamId || "default";
    const cached = await this.cache.loadMessages(teamId, channelId);
    const merged = this.cache.mergeMessages(cached.rows, [message]);
    await this.cache.saveMessages(teamId, channelId, merged);
    this.hub?.broadcast({ type: "slack.message", message });
    return message;
  }

  async searchGiphy(query: string, opts?: { live?: boolean }): Promise<SlackGifSearch> {
    await this.requireClient();
    return this.api.searchGiphy(query, opts?.live === false ? false : undefined);
  }

  async fetchMedia(url: string): Promise<{ bytes: Uint8Array; mime: string }> {
    const account = await this.requireClient();
    if (!isSlackPrivateFileUrl(url)) throw new Error("Only Slack file URLs can be proxied");
    return this.api.fetchPrivateFile(account, url);
  }

  watch(channelId: string, oldest?: string): void {
    this.watching = { channelId, oldest };
    if (this.pollTimer) return;
    this.pollTimer = setInterval(() => {
      void this.pollOpen();
    }, 15_000);
  }

  unwatch(): void {
    this.watching = undefined;
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = undefined;
  }

  async run(input: SlackRunInput): Promise<{ sessionId: string; created: boolean }> {
    const account = await this.requireClient();
    const userId = input.userId?.trim() || account.userId;
    if (account.userId && userId && userId !== account.userId) {
      throw new Error("Only the signed-in Slack user can start Locus from Slack");
    }
    if (!slackChannelAllowed(account, input.channelId)) {
      throw new Error("This channel is not on the Slack allowlist");
    }
    const threadTs = slackThreadTs(input.messageTs, input.threadTs) || input.messageTs || "";
    if (!threadTs) throw new Error("thread_ts or message_ts is required");
    const instruction = input.text.trim();
    const recipeId = input.recipeId?.trim();
    const recipe = recipeId ? recipeById(recipeId) : undefined;
    if (recipeId && !recipe) throw new Error(`Unknown recipe ${recipeId}`);
    if (isSlackStopText(instruction)) {
      const existing = await this.findBound(input.channelId, threadTs);
      if (existing) await this.sessions.abortChat(existing.id);
      return { sessionId: existing?.id ?? "", created: false };
    }
    const excerpt = await this.excerpt(account, input.channelId, threadTs, input.sinceTs);
    const composed = recipe
      ? [recipe.prompt, instruction && instruction !== recipe.prompt ? instruction : ""]
          .filter(Boolean)
          .join("\n\n")
      : instruction;
    // Attach the repo the PR link points at, so git_pr_get / git_pr_review can resolve it.
    const repos = await this.store.loadRepos();
    const target = resolveSlackRunRepo({
      instruction,
      thread: excerpt,
      repos,
      defaultRepoId: account.defaultRepoId,
    });
    const targetUrl = target.repoId
      ? repos.find((row) => row.id === target.repoId)?.checkout.url
      : target.repo?.url;
    let orient = "";
    if (this.brain) {
      try {
        orient = await this.brain.orient(targetUrl);
      } catch {
        orient = "";
      }
    }
    const prompt = formatSlackRunPrompt({
      instruction: composed,
      channelId: input.channelId,
      threadTs,
      excerpt,
      orient: orient || undefined,
    });
    const existing = recipe ? undefined : await this.findBound(input.channelId, threadTs);
    if (
      existing &&
      (existing.status === "idle" ||
        existing.status === "running" ||
        existing.status === "provisioning")
    ) {
      if (input.providerId?.trim() || input.model?.trim()) {
        const config = await this.store.loadConfig();
        const { provider, model } = resolveSlackRunProvider(config.providers, input, account);
        if (provider.id !== existing.providerId || model !== existing.model) {
          await this.sessions.patchMeta(existing.id, { providerId: provider.id, model });
        }
      }
      if (!existing.repo?.url && targetUrl) {
        await this.sessions.attachRepoIfMissing(existing.id, target);
      }
      await this.sessions.sendChat(existing.id, prompt);
      this.hub?.broadcast({
        type: "slack.run",
        sessionId: existing.id,
        channelId: input.channelId,
        threadTs,
        status: existing.status,
      });
      return { sessionId: existing.id, created: false };
    }
    const config = await this.store.loadConfig();
    const { provider, model } = resolveSlackRunProvider(config.providers, input, account);
    const template = config.templates.find((row) => row.os === "ubuntu") ?? config.templates[0];
    if (!template) throw new Error("No guest template configured");
    const runtime =
      recipe?.runtime ??
      (account.defaultRuntime === "vm" || account.defaultRuntime === "host"
        ? account.defaultRuntime
        : "docker");
    const os =
      recipe?.os ??
      (template.os === "windows-11" || template.os === "windows-10" ? "ubuntu" : template.os);
    const session = await this.sessions.create({
      title: recipe
        ? `${recipe.title}: ${instruction.slice(0, 48)}`.trim()
        : instruction.slice(0, 72) || "Slack",
      os,
      templateId: template.id,
      kind: recipe?.kind,
      runtime,
      dockerImage: runtime === "docker" ? recipe?.dockerImage || DEFAULT_DOCKER_IMAGE : undefined,
      vision: recipe?.vision,
      playbook: recipe?.playbook,
      allowedTools: recipe?.allowedTools,
      providerId: provider.id,
      model,
      repoId: target.repoId,
      repo: target.repo,
      startVm: true,
      prompt,
      slack: {
        teamId: account.teamId || "default",
        channelId: input.channelId,
        threadTs,
      },
    });
    this.hub?.broadcast({
      type: "slack.run",
      sessionId: session.id,
      channelId: input.channelId,
      threadTs,
      status: session.status,
    });
    return { sessionId: session.id, created: true };
  }

  /**
   * Hear about new channel messages and thread replies as Socket Mode delivers them. Only arrives
   * when the Slack app subscribes to `message.channels` / `message.groups` bot events and the bot
   * is in the channel; listeners must keep polling as the fallback. Returns an unsubscribe.
   */
  onChannelMessage(listener: (event: SlackMessageEvent) => void): () => void {
    this.messageListeners.add(listener);
    return () => this.messageListeners.delete(listener);
  }

  /**
   * Clicks on Slack PR reviewer buttons (`block_actions` whose action id starts with
   * `SLACK_REVIEWER_ACTION_PREFIX`), as Socket Mode delivers them. Returns an unsubscribe.
   */
  onReviewerAction(listener: (event: SlackReviewerActionEvent) => void): () => void {
    this.reviewerActionListeners.add(listener);
    return () => this.reviewerActionListeners.delete(listener);
  }

  /**
   * `/review <PR link>` slash commands, as Socket Mode delivers them, with a way to answer only the
   * person who typed it. Returns an unsubscribe.
   */
  onReviewerSlash(listener: (event: SlackReviewerSlashEvent) => void): () => void {
    this.reviewerSlashListeners.add(listener);
    return () => this.reviewerSlashListeners.delete(listener);
  }

  /** Someone opened the app's Home tab (`app_home_opened`). Returns an unsubscribe. */
  onAppHomeOpened(listener: (userId: string) => void): () => void {
    this.appHomeListeners.add(listener);
    return () => this.appHomeListeners.delete(listener);
  }

  /** Set one user's App Home tab (`views.publish`, bot token). */
  async publishHome(userId: string, view: unknown): Promise<void> {
    const account = await this.requireClient();
    await this.api.publishHome(account, userId, view);
  }

  /** An ephemeral answer through Slack's `response_url`, only ever to Slack's own hook host. */
  private ephemeralResponder(
    responseUrl: string | undefined,
  ): ((text: string) => Promise<void>) | undefined {
    if (!responseUrl || !/^https:\/\/hooks\.slack\.com\//.test(responseUrl)) return undefined;
    return async (text: string) => {
      const res = await this.fetchFn(responseUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ response_type: "ephemeral", replace_original: false, text }),
      });
      if (!res.ok) throw new Error(`Slack response_url ${res.status}`);
    };
  }

  /** Hand a reviewer button click to the reviewer service, with a way to answer only the clicker. */
  private routeReviewerAction(payload: Record<string, unknown>): void {
    const action = (
      payload.actions as
        | Array<{
            action_id?: string;
            value?: string;
            block_id?: string;
            action_ts?: string;
            selected_option?: { value?: string };
          }>
        | undefined
    )?.[0];
    const user = payload.user as { id?: string; username?: string; name?: string } | undefined;
    const channel = payload.channel as { id?: string } | undefined;
    const container = payload.container as
      { message_ts?: string; thread_ts?: string; channel_id?: string } | undefined;
    const message = payload.message as { ts?: string; thread_ts?: string } | undefined;
    const channelId = channel?.id ?? container?.channel_id ?? "";
    if (!action?.action_id || !user?.id || !channelId) return;
    const responseUrl = payloadString(payload.response_url);
    const event: SlackReviewerActionEvent = {
      actionId: action.action_id,
      value: action.selected_option?.value ?? action.value,
      ...(action.block_id ? { blockId: action.block_id } : {}),
      userId: user.id,
      ...(user.username || user.name ? { userName: user.username ?? user.name } : {}),
      channelId,
      ...(message?.ts || container?.message_ts
        ? { messageTs: message?.ts ?? container?.message_ts }
        : {}),
      ...(message?.thread_ts || container?.thread_ts
        ? { threadTs: message?.thread_ts ?? container?.thread_ts }
        : {}),
      ...(action.action_ts ? { actionTs: action.action_ts } : {}),
      // Only Slack's own hook host: the URL comes from Slack, but never post anywhere else.
      ...(responseUrl && /^https:\/\/hooks\.slack\.com\//.test(responseUrl)
        ? {
            respond: async (text: string) => {
              const res = await this.fetchFn(responseUrl, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                  response_type: "ephemeral",
                  replace_original: false,
                  text,
                }),
              });
              if (!res.ok) throw new Error(`Slack response_url ${res.status}`);
            },
          }
        : {}),
    };
    for (const listener of this.reviewerActionListeners) {
      try {
        listener(event);
      } catch {
        /* a listener's failure must not stop the others */
      }
    }
  }

  private async onEnvelope(envelope: SlackSocketEnvelope): Promise<void> {
    const payload = envelope.payload ?? {};
    const type = typeof payload.type === "string" ? payload.type : envelope.type;
    if (envelope.type === "events_api" || type === "event_callback") {
      const raw = payload.event as { type?: string; user?: string; tab?: string } | undefined;
      if (raw?.type === "app_home_opened") {
        if (raw.user && (raw.tab ?? "home") === "home") {
          for (const listener of this.appHomeListeners) {
            try {
              listener(raw.user);
            } catch {
              /* a listener's failure must not stop the others */
            }
          }
        }
        return;
      }
      const event = parseSlackMessageEvent(payload.event);
      if (event) {
        for (const listener of this.messageListeners) {
          try {
            listener(event);
          } catch {
            /* a listener's failure must not stop the others */
          }
        }
      }
      return;
    }
    if (type === "slash_commands" || typeof payload.command === "string") {
      const command = String(payload.command ?? "");
      if (command === "/review") {
        const event: SlackReviewerSlashEvent = {
          text: typeof payload.text === "string" ? payload.text : "",
          userId: String(payload.user_id ?? ""),
          channelId: String(payload.channel_id ?? ""),
        };
        const respond = this.ephemeralResponder(payloadString(payload.response_url));
        if (respond) event.respond = respond;
        for (const listener of this.reviewerSlashListeners) {
          try {
            listener(event);
          } catch {
            /* a listener's failure must not stop the others */
          }
        }
        return;
      }
      if (command && command !== "/locus") return;
      const text = typeof payload.text === "string" ? payload.text : "";
      const channelId = String(payload.channel_id ?? payload.channel ?? "");
      const userId = String(payload.user_id ?? payload.user ?? "");
      if (!channelId) return;
      const bound = await this.bindMessage(channelId, {
        messageTs: payloadString(payload.message_ts),
        threadTs: payloadString(payload.thread_ts),
      });
      await this.run({
        channelId,
        threadTs: bound.threadTs,
        messageTs: bound.messageTs,
        text,
        userId,
      });
      return;
    }
    if (type === "block_actions") {
      const first = (payload.actions as Array<{ action_id?: string }> | undefined)?.[0];
      if (isSlackReviewerActionId(first?.action_id)) {
        this.routeReviewerAction(payload);
        return;
      }
      const action = (
        payload.actions as Array<{ action_id?: string; value?: string }> | undefined
      )?.[0];
      const decision =
        action?.action_id === slackApprovalActionId("approved")
          ? "approved"
          : action?.action_id === slackApprovalActionId("denied")
            ? "denied"
            : undefined;
      const parsed = action?.value ? parseSlackApprovalValue(action.value) : undefined;
      if (!decision || !parsed) return;
      const session = await this.sessions.get(parsed.sessionId);
      if (!session) return;
      let toolName = "";
      for (const message of session.messages) {
        const call = message.toolCalls?.find((item) => item.id === parsed.callId);
        if (call) {
          toolName = call.name;
          break;
        }
      }
      if (!slackCanApproveTool(toolName)) {
        const channelId = String(
          (payload.channel as { id?: string } | undefined)?.id ?? session.slack?.channelId ?? "",
        );
        if (channelId) {
          await this.post(
            channelId,
            "That tool cannot be approved from Slack. Open Locus for git_push and other forge writes.",
            session.slack?.threadTs,
            undefined,
            "bot",
          );
        }
        return;
      }
      await this.sessions.resolveApproval(parsed.sessionId, parsed.callId, decision);
      return;
    }
    if (type === "shortcut" || type === "message_action") {
      const channelId = String(
        (payload.channel as { id?: string } | undefined)?.id ?? payload.channel_id ?? "",
      );
      const message = payload.message as
        { ts?: string; thread_ts?: string; text?: string } | undefined;
      const user = payload.user as { id?: string } | undefined;
      const userId = String(user?.id ?? payload.user_id ?? "");
      if (!channelId || !message?.ts) return;
      await this.run({
        channelId,
        threadTs: message.thread_ts,
        messageTs: message.ts,
        text: "Work from this Slack message.",
        userId,
      });
    }
  }

  private async bindMessage(
    channelId: string,
    input: { messageTs?: string; threadTs?: string },
  ): Promise<{ messageTs: string; threadTs?: string }> {
    const bound = slackThreadTs(input.messageTs, input.threadTs);
    if (bound) return { messageTs: bound, threadTs: input.threadTs || bound };
    try {
      const rows = await this.history(channelId);
      const latest = rows.filter((row) => isSlackChannelMessage(row)).at(-1);
      if (latest) {
        const ts = slackThreadTs(latest.ts, latest.threadTs) || latest.ts;
        return { messageTs: ts, threadTs: ts };
      }
    } catch {
      /* fall through */
    }
    const fallback = `${Date.now() / 1000}`;
    return { messageTs: fallback };
  }

  private async pollOpen(): Promise<void> {
    const watching = this.watching;
    if (!watching) return;
    try {
      const account = await this.requireClient();
      const incoming = await this.api.history(account, watching.channelId, {
        oldest: watching.oldest,
        limit: 80,
      });
      const fresh = watching.oldest
        ? incoming.filter((row) => row.ts > watching.oldest!)
        : incoming;
      if (!fresh.length) return;
      const teamId = account.teamId || "default";
      const cached = await this.cache.loadMessages(teamId, watching.channelId);
      const merged = this.cache.mergeMessages(cached.rows, fresh);
      await this.cache.saveMessages(teamId, watching.channelId, merged);
      const newest = fresh.at(-1)?.ts;
      if (newest) this.watching = { channelId: watching.channelId, oldest: newest };
      for (const message of fresh) {
        this.hub?.broadcast({
          type: "slack.message",
          message: rewriteSlackMessageMedia(message),
        });
      }
    } catch {
      /* keep last snapshot */
    }
  }

  private async excerpt(
    account: IntegrationAccount,
    channelId: string,
    threadTs: string,
    sinceTs?: string,
  ): Promise<string> {
    try {
      if (sinceTs) {
        const rows = await this.api.history(account, channelId, {
          oldest: sinceTs,
          limit: 40,
        });
        return formatSlackExcerpt(messagesSinceTs(rows, sinceTs));
      }
      const rows = await this.api.replies(account, channelId, threadTs);
      return formatSlackExcerpt(
        rows.length ? rows : await this.api.history(account, channelId, { limit: 20 }),
      );
    } catch {
      return "(could not load thread)";
    }
  }

  private async findBound(channelId: string, threadTs: string) {
    const sessions = await this.sessions.list();
    return sessions
      .filter(
        (row) =>
          !row.archived && row.slack?.channelId === channelId && row.slack?.threadTs === threadTs,
      )
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  }

  private scheduleConversationRefresh(account: IntegrationAccount): void {
    if (this.conversationRefresh) return;
    this.conversationRefresh = this.refreshConversations(account)
      .then((rows) => {
        for (const row of rows) {
          this.hub?.broadcast({ type: "slack.channel", conversation: row });
        }
      })
      .catch(() => undefined)
      .finally(() => {
        this.conversationRefresh = undefined;
      });
  }

  private async refreshConversations(account: IntegrationAccount): Promise<SlackConversation[]> {
    const teamId = account.teamId || "default";
    const rows = await this.api.listConversations(account);
    const allow = account.allowedSlackChannelIds;
    const filtered = allow?.length ? rows.filter((row) => allow.includes(row.id)) : rows;
    const starred = await this.cache.loadStars(teamId);
    const withStars = this.cache.applyStars(filtered, starred);
    await this.cache.saveConversations(teamId, withStars);
    return withStars;
  }

  private scheduleEmojiRefresh(account: IntegrationAccount): void {
    if (this.emojiRefresh) return;
    this.emojiRefresh = this.refreshEmoji(account)
      .then(() => undefined)
      .catch(() => undefined)
      .finally(() => {
        this.emojiRefresh = undefined;
      });
  }

  private async refreshEmoji(account: IntegrationAccount): Promise<SlackEmojiMap> {
    const map = await this.api.listEmoji(account);
    await this.cache.saveEmoji(account.teamId || "default", map);
    return map;
  }

  private scheduleHistoryRefresh(account: IntegrationAccount, channelId: string): void {
    if (this.historyRefresh.has(channelId)) return;
    const pending = this.refreshHistory(account, channelId)
      .catch(() => undefined)
      .finally(() => {
        this.historyRefresh.delete(channelId);
      });
    this.historyRefresh.set(channelId, pending);
  }

  private async refreshHistory(account: IntegrationAccount, channelId: string): Promise<void> {
    const teamId = account.teamId || "default";
    const cached = await this.cache.loadMessages(teamId, channelId);
    const rows = await this.api.history(account, channelId);
    const merged = this.cache.mergeMessages(cached.rows, rows);
    await this.cache.saveMessages(teamId, channelId, merged);
    const newestCached = cached.rows.at(-1)?.ts;
    for (const message of merged) {
      if (newestCached && message.ts <= newestCached) continue;
      this.hub?.broadcast({
        type: "slack.message",
        message: rewriteSlackMessageMedia(message),
      });
    }
    const newest = merged.at(-1)?.ts;
    if (this.watching?.channelId === channelId && newest) {
      this.watching = { channelId, oldest: newest };
    }
  }

  private async account(): Promise<IntegrationAccount | undefined> {
    const config = await this.store.loadConfig();
    return (config.integrations ?? []).find((row) => slackClientReady(row));
  }

  private async requireClient(): Promise<IntegrationAccount> {
    const account = await this.account();
    if (!account)
      throw new Error("Sign in with Slack in Settings → Integrations so Locus can act as you");
    if (!account.teamId) {
      try {
        const ident = await this.api.authTest(account);
        const config = await this.store.loadConfig();
        const integrations = (config.integrations ?? []).map((row) =>
          row.id === account.id
            ? {
                ...row,
                teamId: ident.teamId,
                teamName: ident.teamName,
                userId: ident.userId,
                userName: ident.userName,
              }
            : row,
        );
        await this.store.saveConfig({ ...config, integrations });
        return integrations.find((row) => row.id === account.id) ?? { ...account, ...ident };
      } catch {
        return { ...account, teamId: account.teamId || "default" };
      }
    }
    return account;
  }

  private assertChannelAllowed(account: IntegrationAccount, channelId: string): void {
    if (!slackChannelAllowed(account, channelId)) {
      throw new Error("This channel is not on the Slack allowlist");
    }
  }

  private broadcastStatus(): void {
    this.hub?.broadcast({
      type: "slack.status",
      connected: this.lastStatus.connected,
      socket: this.lastStatus.socket,
      teamId: this.lastStatus.teamId,
      teamName: this.lastStatus.teamName,
      userId: this.lastStatus.userId,
      userName: this.lastStatus.userName,
      avatarUrl: this.lastStatus.avatarUrl,
      canPostAsBot: this.lastStatus.canPostAsBot,
    });
  }
}

function payloadString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/**
 * A `message` (or `app_mention`) event from Socket Mode: enough to know where to look. `text` is
 * only a hint for cheap filtering; listeners read the message itself from the API before acting.
 */
export interface SlackMessageEvent {
  channelId: string;
  ts: string;
  /** Set on thread replies (and on a thread root that has replies). */
  threadTs?: string;
  text?: string;
}

export function parseSlackMessageEvent(raw: unknown): SlackMessageEvent | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const event = raw as Record<string, unknown>;
  if (event.type !== "message" && event.type !== "app_mention") return undefined;
  const channelId = typeof event.channel === "string" ? event.channel : "";
  const nested = event.message as Record<string, unknown> | undefined;
  const ts =
    typeof event.ts === "string" ? event.ts : typeof nested?.ts === "string" ? nested.ts : "";
  if (!channelId || !ts) return undefined;
  const threadTs =
    typeof event.thread_ts === "string"
      ? event.thread_ts
      : typeof nested?.thread_ts === "string"
        ? nested.thread_ts
        : undefined;
  const text =
    typeof event.text === "string"
      ? event.text
      : typeof nested?.text === "string"
        ? nested.text
        : undefined;
  return {
    channelId,
    ts,
    ...(threadTs ? { threadTs } : {}),
    ...(text !== undefined ? { text } : {}),
  };
}
