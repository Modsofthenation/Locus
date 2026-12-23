import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import {
  BOARD_CHAT_TOOLS,
  BOARD_DEFAULT_SIZE,
  BOARD_IMAGE_MIMES,
  BOARD_PLAYBOOK,
  applyBoardChanges,
  boardAssetExt,
  boardFreeSlot,
  boardObjectName,
  boardStarterObjects,
  boardSummary,
  boardTitleFromStarter,
  clusterBoardStickies,
  connectBoardObjects,
  dropBoardObjects,
  formatBoardSelection,
  formatBoardSlice,
  formatFrameBrief,
  growBoardFrame,
  isBoardAssetId,
  isBoardRunTarget,
  isBoardStarter,
  parseBoardComment,
  parseBoardDocument,
  parseBoardObject,
  hydrateBoardObject,
  pinPlanObjectsToFrame,
  rehomeBoardObjects,
  remapBoardObjects,
  selectionBounds,
  snapBoardCoord,
  type BoardChanges,
  type BoardComment,
  type BoardDocument,
  type BoardObject,
  type BoardRunTarget,
  type BoardStarter,
  type BoardSummary,
  type CreateBoardInput,
  type CreateSessionInput,
  type PatchBoardInput,
} from "@locus/shared";
import type { ToolResult } from "@locus/guest-agent";
import { replaceFile } from "../core/atomic.js";
import type { Hub } from "../core/hub.js";
import type { JsonStore } from "../core/store.js";
import type { SessionService } from "../session/sessions.js";

function stamp(date = new Date()): string {
  return date.toISOString();
}

function remapStarter(starter: BoardStarter): BoardObject[] {
  const seed = boardStarterObjects(starter);
  const ids = new Map<string, string>();
  for (const obj of seed) ids.set(obj.id, randomUUID());
  return seed.map((obj) => ({
    ...obj,
    id: ids.get(obj.id) ?? randomUUID(),
    frameId: obj.frameId ? ids.get(obj.frameId) : undefined,
    fromId: obj.fromId ? ids.get(obj.fromId) : undefined,
    toId: obj.toId ? ids.get(obj.toId) : undefined,
  }));
}

function parseChanges(raw: BoardChanges): BoardChanges {
  const rows = <T>(value: T[] | undefined): T[] => (Array.isArray(value) ? value : []);
  return {
    add: rows(raw.add)
      .map(parseBoardObject)
      .filter((row): row is BoardObject => Boolean(row))
      .map(hydrateBoardObject),
    patch: rows(raw.patch).filter(
      (row) => row && typeof row.id === "string" && row.set && typeof row.set === "object",
    ),
    remove: rows(raw.remove).filter((row) => typeof row === "string"),
    comments: rows(raw.comments)
      .map(parseBoardComment)
      .filter((row): row is BoardComment => Boolean(row)),
  };
}

/** Objects from an exported file. Its images live in the board they came from, so they stay out. */
function importedObjects(raw: unknown[]): BoardObject[] {
  const objects = raw
    .map(parseBoardObject)
    .filter((row): row is BoardObject => Boolean(row) && row?.type !== "image")
    .map(hydrateBoardObject);
  return remapBoardObjects(objects);
}

export class BoardService {
  private readonly queues = new Map<string, Promise<unknown>>();

  constructor(
    private readonly store: JsonStore,
    private readonly hub: Hub,
    private readonly sessions: SessionService,
  ) {}

  private root(): string {
    return join(this.store.dataDir, "boards");
  }

  private dir(id: string): string {
    return join(this.root(), id);
  }

  private path(id: string): string {
    return join(this.dir(id), "board.json");
  }

  private assetsDir(id: string): string {
    return join(this.dir(id), "assets");
  }

  async list(): Promise<BoardSummary[]> {
    await mkdir(this.root(), { recursive: true, mode: 0o700 });
    let names: string[] = [];
    try {
      names = await readdir(this.root());
    } catch {
      return [];
    }
    const rows: BoardSummary[] = [];
    for (const name of names) {
      const board = await this.get(name);
      if (board && !board.archived) rows.push(boardSummary(board));
    }
    rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return rows;
  }

  async get(id: string): Promise<BoardDocument | undefined> {
    const key = id.trim();
    if (!key || key.includes("..") || key.includes("/") || key.includes("\\")) return undefined;
    try {
      const raw = JSON.parse(await readFile(this.path(key), "utf8")) as unknown;
      return parseBoardDocument(raw);
    } catch {
      return undefined;
    }
  }

  async require(id: string): Promise<BoardDocument> {
    const board = await this.get(id);
    if (!board) throw new Error("Board not found");
    return board;
  }

  /** One read-modify-write at a time per board, so two writers cannot drop each other's edits. */
  private async mutate(
    id: string,
    edit: (board: BoardDocument) => BoardDocument,
  ): Promise<BoardDocument> {
    const run = (this.queues.get(id) ?? Promise.resolve())
      .catch(() => undefined)
      .then(async () => this.write(edit(await this.require(id))));
    this.queues.set(id, run);
    try {
      return await run;
    } finally {
      if (this.queues.get(id) === run) this.queues.delete(id);
    }
  }

  private async write(board: BoardDocument): Promise<BoardDocument> {
    await mkdir(this.dir(board.id), { recursive: true, mode: 0o700 });
    const next = { ...board, updatedAt: stamp() };
    await replaceFile(this.path(next.id), JSON.stringify(next, null, 2));
    this.hub.broadcast({ type: "board.updated", board: next });
    return next;
  }

  async create(input: CreateBoardInput = {}): Promise<BoardDocument> {
    const starter = isBoardStarter(input.starter) ? input.starter : undefined;
    const imported = Array.isArray(input.objects) ? importedObjects(input.objects) : undefined;
    if (imported && !imported.length) throw new Error("That file has no board objects");
    const title = input.title?.trim() || boardTitleFromStarter(starter);
    const board: BoardDocument = {
      id: randomUUID(),
      title,
      createdAt: stamp(),
      updatedAt: stamp(),
      objects: imported ?? remapStarter(starter ?? "blank"),
      comments: [],
      starter: starter ?? "blank",
    };
    const saved = await this.write(board);
    const prompt = input.prompt?.trim();
    if (prompt) {
      await this.ensureChat(saved.id, prompt);
      return (await this.get(saved.id)) ?? saved;
    }
    return saved;
  }

  async patch(id: string, input: PatchBoardInput): Promise<BoardDocument> {
    return this.mutate(id, (stored) => {
      let board = stored;
      if (typeof input.title === "string" && input.title.trim()) board.title = input.title.trim();
      if (Array.isArray(input.objects)) {
        board.objects = input.objects
          .map(parseBoardObject)
          .filter((row): row is BoardObject => Boolean(row))
          .map(hydrateBoardObject);
      }
      if (Array.isArray(input.comments)) {
        board.comments = input.comments
          .map(parseBoardComment)
          .filter((row): row is BoardComment => Boolean(row));
      }
      if (input.changes && typeof input.changes === "object") {
        const merged = applyBoardChanges(board, parseChanges(input.changes));
        board = {
          ...merged,
          objects: merged.objects
            .map(parseBoardObject)
            .filter((row): row is BoardObject => Boolean(row)),
        };
      }
      if (input.chatSessionId === null) delete board.chatSessionId;
      else if (typeof input.chatSessionId === "string" && input.chatSessionId.trim())
        board.chatSessionId = input.chatSessionId.trim();
      if (typeof input.archived === "boolean") board.archived = input.archived || undefined;
      return board;
    });
  }

  async duplicate(id: string): Promise<BoardDocument> {
    const src = await this.require(id);
    const copy: BoardDocument = {
      ...src,
      id: randomUUID(),
      title: `${src.title} copy`,
      createdAt: stamp(),
      updatedAt: stamp(),
      chatSessionId: undefined,
      comments: src.comments.map((row) => ({ ...row, id: randomUUID() })),
    };
    const saved = await this.write(copy);
    try {
      await cp(this.assetsDir(id), this.assetsDir(copy.id), { recursive: true });
    } catch {
      /* no assets */
    }
    return saved;
  }

  async putAsset(
    id: string,
    input: { bytes: Uint8Array; mime?: string; name?: string },
  ): Promise<{ assetId: string; mime: string }> {
    await this.require(id);
    const offered = (input.mime ?? "").trim().toLowerCase();
    const fromName = (input.name ?? "").toLowerCase();
    const mime = BOARD_IMAGE_MIMES.includes(offered as (typeof BOARD_IMAGE_MIMES)[number])
      ? offered
      : fromName.endsWith(".png")
        ? "image/png"
        : fromName.endsWith(".jpg") || fromName.endsWith(".jpeg")
          ? "image/jpeg"
          : fromName.endsWith(".gif")
            ? "image/gif"
            : fromName.endsWith(".webp")
              ? "image/webp"
              : "";
    const ext = boardAssetExt(mime);
    if (!ext) throw new Error("Paste a PNG, JPEG, GIF, or WebP");
    if (!input.bytes.byteLength) throw new Error("file is empty");
    if (input.bytes.byteLength > 10 * 1024 * 1024) throw new Error("Image is larger than 10 MiB");
    const assetId = `${randomUUID()}.${ext}`;
    await mkdir(this.assetsDir(id), { recursive: true, mode: 0o700 });
    await writeFile(join(this.assetsDir(id), assetId), input.bytes, { mode: 0o600 });
    return { assetId, mime };
  }

  async getAsset(id: string, assetId: string): Promise<{ bytes: Buffer; mime: string }> {
    await this.require(id);
    if (!isBoardAssetId(assetId)) throw new Error("Not found");
    try {
      const bytes = await readFile(join(this.assetsDir(id), assetId));
      const mime = assetId.endsWith(".png")
        ? "image/png"
        : assetId.endsWith(".gif")
          ? "image/gif"
          : assetId.endsWith(".webp")
            ? "image/webp"
            : "image/jpeg";
      return { bytes, mime };
    } catch {
      throw new Error("Not found");
    }
  }

  async remove(id: string): Promise<void> {
    // Let a save in progress finish, or it would write the board back after the delete.
    await this.queues.get(id)?.catch(() => undefined);
    const board = await this.get(id);
    if (!board) return;
    await rm(this.dir(id), { recursive: true, force: true });
    this.hub.broadcast({ type: "board.deleted", id });
  }

  /**
   * Create objects, or change the given fields of ones that exist. A new object without a
   * position gets a free spot, in its frame when it names one.
   */
  async upsertObjects(id: string, incoming: unknown[]): Promise<BoardDocument> {
    return this.mutate(id, (board) => {
      let objects = board.objects;
      const homeless = new Set<string>();
      let count = 0;
      for (const raw of incoming) {
        if (!raw || typeof raw !== "object") continue;
        const value = raw as Record<string, unknown>;
        const key = typeof value.id === "string" ? value.id.trim() : "";
        const prev = key ? objects.find((row) => row.id === key) : undefined;
        const type = (prev?.type ?? value.type) as BoardObject["type"];
        const size = BOARD_DEFAULT_SIZE[type];
        const obj = parseBoardObject(
          prev ? { ...prev, ...value, id: key } : { ...size, ...value, id: key || randomUUID() },
        );
        if (!obj) continue;
        count += 1;
        if (prev) {
          objects = objects.map((row) => (row.id === obj.id ? obj : row));
          const moved = ["x", "y", "w", "h"].some((field) => value[field] !== undefined);
          if (moved && value.frameId === undefined) homeless.add(obj.id);
          continue;
        }
        if (obj.type !== "connector" && (value.x == null || value.y == null)) {
          const frame = objects.find((row) => row.id === obj.frameId && row.type === "frame");
          Object.assign(obj, boardFreeSlot(objects, obj, frame));
        }
        if (!obj.frameId) homeless.add(obj.id);
        objects = [...objects, hydrateBoardObject(obj)];
        if (obj.frameId) objects = growBoardFrame(objects, obj.frameId);
      }
      if (!count) throw new Error("No valid objects");
      return { ...board, objects: rehomeBoardObjects(objects, homeless) };
    });
  }

  async deleteObjects(id: string, ids: string[]): Promise<BoardDocument> {
    return this.mutate(id, (board) =>
      dropBoardObjects(board, ids.map((row) => row.trim()).filter(Boolean)),
    );
  }

  async addComment(
    id: string,
    input: { objectId: string; body: string; author?: "operator" | "agent" },
  ): Promise<BoardDocument> {
    const objectId = input.objectId.trim();
    const body = input.body.trim();
    if (!objectId || !body) throw new Error("object_id and body are required");
    return this.mutate(id, (board) => {
      if (!board.objects.some((row) => row.id === objectId)) throw new Error("Object not found");
      board.comments.push({
        id: randomUUID(),
        objectId,
        body,
        author: input.author === "agent" ? "agent" : "operator",
        createdAt: stamp(),
      });
      return board;
    });
  }

  async resolveComment(id: string, commentId: string, resolved = true): Promise<BoardDocument> {
    return this.mutate(id, (board) => {
      const row = board.comments.find((item) => item.id === commentId);
      if (!row) throw new Error("Comment not found");
      row.resolved = resolved || undefined;
      return board;
    });
  }

  private async defaultCreateFields(): Promise<
    Pick<CreateSessionInput, "os" | "templateId" | "providerId" | "model">
  > {
    const config = await this.store.loadConfig();
    const template =
      config.templates.find((row) => row.os === "ubuntu") ??
      config.templates.find((row) => !row.os.startsWith("windows")) ??
      config.templates[0];
    const provider = config.providers[0];
    if (!template || !provider) throw new Error("Finish setup before running a board");
    return {
      os: template.os,
      templateId: template.id,
      providerId: provider.id,
      model: provider.defaultModel || provider.models[0] || "mock",
    };
  }

  async ensureChat(
    id: string,
    prompt?: string,
  ): Promise<{ board: BoardDocument; sessionId: string }> {
    const board = await this.require(id);
    if (board.chatSessionId) {
      const existing = await this.sessions.get(board.chatSessionId);
      if (existing) {
        if (prompt?.trim()) {
          await this.sessions.sendChat(board.chatSessionId, prompt.trim());
        }
        return { board, sessionId: existing.id };
      }
    }
    const defaults = await this.defaultCreateFields();
    const session = await this.sessions.create({
      ...defaults,
      title: board.title,
      kind: "board",
      runtime: "host",
      startVm: false,
      boardId: board.id,
      playbook: BOARD_PLAYBOOK,
      allowedTools: [...BOARD_CHAT_TOOLS],
      webSearch: true,
      prompt: prompt?.trim() || undefined,
    });
    const next = await this.patch(board.id, { chatSessionId: session.id });
    return { board: next, sessionId: session.id };
  }

  /** Start a session from a frame, or from any objects on the board, and pin its card there. */
  async runFrame(
    id: string,
    input: {
      frameId?: string;
      objectIds?: string[];
      target: BoardRunTarget;
      repoId?: string;
      note?: string;
    },
  ): Promise<{ board: BoardDocument; sessionId: string }> {
    if (!isBoardRunTarget(input.target)) throw new Error("Pick agent, design, or plan");
    const board = await this.require(id);
    const frame = input.frameId
      ? board.objects.find((row) => row.id === input.frameId && row.type === "frame")
      : undefined;
    if (input.frameId && !frame) throw new Error("Frame not found");
    const picked = new Set(input.objectIds ?? []);
    const chosen = board.objects.filter((row) => picked.has(row.id));
    if (!frame && !chosen.length) throw new Error("Pick a frame or at least one object");
    const note = input.note?.trim();
    const brief = [
      note,
      frame
        ? formatFrameBrief(board, frame.id)
        : formatBoardSelection(
            board,
            chosen.map((row) => row.id),
          ),
    ]
      .filter(Boolean)
      .join("\n\n");
    const defaults = await this.defaultCreateFields();
    const name = frame
      ? frame.text?.trim()
      : chosen.map(boardObjectName).find((row) => row.length > 0);
    const title = `${name?.slice(0, 60) || board.title} · ${input.target}`;
    let session;
    if (input.target === "design") {
      session = await this.sessions.create({
        ...defaults,
        title,
        kind: "design",
        startVm: true,
        prompt: brief,
      });
    } else {
      const prompt = input.target === "plan" ? `/plan\n${brief}` : brief;
      session = await this.sessions.create({
        ...defaults,
        title,
        kind: "agent",
        runtime: "docker",
        dockerImage: "locus/agent",
        startVm: true,
        repoId: input.repoId?.trim() || undefined,
        prompt,
      });
    }
    const card: BoardObject = {
      id: randomUUID(),
      type: "card",
      x: 0,
      y: 0,
      ...BOARD_DEFAULT_SIZE.card,
      cite: {
        kind: input.target === "design" ? "design" : "agent",
        sessionId: session.id,
        label: session.title,
      },
      text: session.title,
    };
    const next = await this.mutate(board.id, (current) => {
      if (frame) {
        const home = current.objects.find((row) => row.id === frame.id);
        Object.assign(card, boardFreeSlot(current.objects, card, home));
        if (home) card.frameId = home.id;
        const objects = [...current.objects, card];
        return { ...current, objects: home ? growBoardFrame(objects, home.id) : objects };
      }
      const box = selectionBounds(
        current.objects,
        chosen.map((row) => row.id),
      );
      Object.assign(
        card,
        box
          ? { x: snapBoardCoord(box.x + box.w + 60), y: snapBoardCoord(box.y) }
          : boardFreeSlot(current.objects, card),
      );
      const objects = rehomeBoardObjects([...current.objects, card], new Set([card.id]));
      const source = chosen.length === 1 ? chosen[0]! : undefined;
      return {
        ...current,
        objects: source ? connectBoardObjects(objects, source.id, card.id) : objects,
      };
    });
    return { board: next, sessionId: session.id };
  }

  async pinPlan(id: string, input: { frameId: string; sessionId: string }): Promise<BoardDocument> {
    const board = await this.require(id);
    const frame = board.objects.find((row) => row.id === input.frameId && row.type === "frame");
    if (!frame) throw new Error("Frame not found");
    const session = await this.sessions.get(input.sessionId);
    if (!session) throw new Error("Session not found");
    const plan = session.plan;
    if (!plan?.items?.length && !plan?.files?.length && !plan?.risks?.length) {
      throw new Error("That session has no plan to pin");
    }
    const objects = pinPlanObjectsToFrame(frame, plan?.items ?? [], {
      files: plan?.files,
      risks: plan?.risks,
    });
    if (!objects.length) throw new Error("Plan had no steps to pin");
    return this.upsertObjects(board.id, objects);
  }

  private async lockedIds(id: string): Promise<Set<string>> {
    const board = await this.require(id);
    return new Set(board.objects.filter((row) => row.locked).map((row) => row.id));
  }

  async executeTool(
    sessionBoardId: string | undefined,
    name: string,
    args: Record<string, unknown>,
  ): Promise<ToolResult> {
    const boardId =
      (typeof args.board_id === "string" && args.board_id.trim()) || sessionBoardId || "";
    if (name === "board_list") {
      const rows = await this.list();
      return { ok: true, output: JSON.stringify(rows, null, 2) };
    }
    if (!boardId) return { ok: false, output: "Pass board_id or use a board chat." };
    if (name === "board_get") {
      const board = await this.require(boardId);
      const frameId = typeof args.frame_id === "string" ? args.frame_id.trim() : "";
      return { ok: true, output: formatBoardSlice(board, frameId ? { frameId } : undefined) };
    }
    if (name === "board_upsert") {
      const objects = Array.isArray(args.objects) ? args.objects : [args];
      const held = await this.lockedIds(boardId);
      const open = objects.filter((row) => !held.has(String((row as { id?: unknown })?.id ?? "")));
      const skipped = objects.length - open.length;
      if (skipped && !open.length) {
        return { ok: false, output: "The operator locked those objects. Nothing changed." };
      }
      const board = await this.upsertObjects(boardId, open);
      return {
        ok: true,
        output: `Upserted objects on ${board.title} (${board.objects.length} total)${skipped ? `. Skipped ${skipped} the operator locked.` : ""}`,
      };
    }
    if (name === "board_delete") {
      const ids = Array.isArray(args.ids)
        ? args.ids.filter((row): row is string => typeof row === "string")
        : typeof args.id === "string"
          ? [args.id]
          : [];
      const held = await this.lockedIds(boardId);
      const open = ids.filter((row) => !held.has(row.trim()));
      if (ids.length && !open.length) {
        return { ok: false, output: "The operator locked those objects. Nothing changed." };
      }
      const board = await this.deleteObjects(boardId, open);
      const skipped = ids.length - open.length;
      return {
        ok: true,
        output: `Removed ${open.length} object(s) from ${board.title}${skipped ? `. Skipped ${skipped} the operator locked.` : ""}`,
      };
    }
    if (name === "board_cluster") {
      const ids = Array.isArray(args.ids)
        ? args.ids.filter((row): row is string => typeof row === "string")
        : [];
      const held = await this.lockedIds(boardId);
      const open = ids.filter((row) => !held.has(row.trim()));
      let frames = 0;
      const next = await this.mutate(boardId, (board) => {
        const clustered = clusterBoardStickies(board.objects, open);
        frames = clustered.frameIds.length;
        return { ...board, objects: clustered.objects };
      });
      if (!frames) return { ok: false, output: "Select at least two stickies to cluster." };
      return {
        ok: true,
        output: `Clustered ${open.length} stickies into ${frames} frame(s) on ${next.title}`,
      };
    }
    if (name === "board_comment") {
      const objectId =
        typeof args.object_id === "string" ? args.object_id : String(args.objectId ?? "");
      const body = typeof args.body === "string" ? args.body : String(args.text ?? "");
      const board = await this.addComment(boardId, { objectId, body, author: "agent" });
      return { ok: true, output: `Commented on ${objectId} (${board.comments.length} comments)` };
    }
    return { ok: false, output: `Unknown board tool ${name}` };
  }
}
