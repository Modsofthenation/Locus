/**
 * CLI agents (Claude Code, Kiro, Codex, …) return images from tools such as Read as content
 * blocks (`{"type":"image","source":{"data":"iVBOR…"}}`, `{"type":"image","data":"…"}`). The
 * provider adapters stringify those blocks, so the chat would show base64 text. This pulls the
 * images out so the chat can show them, and leaves a short note in the text in their place.
 */

export interface ToolResultImage {
  base64: string;
  mime: string;
}

/** At most this many images are taken from one tool result. */
export const MAX_TOOL_RESULT_IMAGES = 4;

/** Shorter runs are not worth treating as an image (and are unlikely to be one). */
const MIN_IMAGE_BASE64 = 64;

/** A quoted JSON string value of base64 (JSON may escape `/` as `\/`). */
const BASE64_STRING = /"((?:[A-Za-z0-9+=]|\\?\/){64,})"/g;

const SIGNATURES: Array<[prefix: string, mime: string]> = [
  ["iVBORw0KGgo", "image/png"],
  ["/9j/", "image/jpeg"],
  ["R0lGOD", "image/gif"],
  ["UklGR", "image/webp"],
];

export function sniffImageBase64(base64: string): string | undefined {
  for (const [prefix, mime] of SIGNATURES) {
    if (base64.startsWith(prefix)) return mime;
  }
  return undefined;
}

export function extractToolResultImages(text: string): {
  text: string;
  images: ToolResultImage[];
} {
  if (!text || text.length < MIN_IMAGE_BASE64 || !/image/i.test(text)) return { text, images: [] };
  const images: ToolResultImage[] = [];
  const out = text.replace(BASE64_STRING, (whole, raw: string) => {
    if (images.length >= MAX_TOOL_RESULT_IMAGES) return whole;
    const base64 = raw.replace(/\\\//g, "/");
    const mime = sniffImageBase64(base64);
    if (!mime) return whole;
    images.push({ base64, mime });
    const kb = Math.max(1, Math.round((base64.length * 3) / 4 / 1024));
    return `"[${mime} ${kb} KB, shown in chat]"`;
  });
  return images.length ? { text: out, images } : { text, images: [] };
}
