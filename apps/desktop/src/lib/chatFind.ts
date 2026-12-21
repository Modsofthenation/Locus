import {
  clusterChatThread,
  isHiddenChatMessage,
  operatorVisibleText,
  type ChatMessage,
} from "@locus/shared";

/** Some providers attach output to calls without emitting separate tool rows. */
export function chatSearchParts(message: ChatMessage, tools: ChatMessage[]) {
  const parts = [message, ...tools].map((row) => ({
    tool: row.role === "tool",
    text: operatorVisibleText(row.role, row.content),
  }));
  const seen = new Set(parts.map((row) => row.text));
  for (const call of message.toolCalls ?? []) {
    for (const text of [call.result, call.error]) {
      if (text && !seen.has(text)) {
        parts.push({ tool: true, text });
        seen.add(text);
      }
    }
  }
  return parts;
}

type FindBlock = { id: string; text: string };

let findBlocksCache: { messages: ChatMessage[]; blocks: FindBlock[] } | undefined;

function findBlocks(messages: ChatMessage[]): FindBlock[] {
  if (findBlocksCache?.messages === messages) return findBlocksCache.blocks;
  const blocks: FindBlock[] = [];
  for (const block of clusterChatThread(messages.filter((row) => !isHiddenChatMessage(row)))) {
    const tools = block.kind === "turn" ? block.tools : [];
    const text = chatSearchParts(block.message, tools)
      .map((row) => row.text)
      .join("\n")
      .toLowerCase();
    blocks.push({ id: block.message.id, text });
  }
  findBlocksCache = { messages, blocks };
  return blocks;
}

export function chatFindHits(messages: ChatMessage[], query: string): string[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  return findBlocks(messages)
    .filter((block) => block.text.includes(q))
    .map((block) => block.id);
}

export function stepChatFindIndex(hits: number, current: number, delta: number): number {
  if (hits <= 0) return 0;
  return (current + delta + hits * 8) % hits;
}
