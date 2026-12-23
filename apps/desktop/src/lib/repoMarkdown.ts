import type { LinkedRepo } from "@locus/shared";
import { repoFileUrl } from "./repoLinks";

function resolve(from: string, target: string): string {
  const parts = target.startsWith("/") ? [] : from.split("/").slice(0, -1);
  for (const part of target.split("/")) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return parts.join("/");
}

function attribute(tag: string, name: string): string {
  return (
    new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i")
      .exec(tag)
      ?.slice(1)
      .find(Boolean) ?? ""
  );
}

/**
 * A repo's markdown, made readable here: layout HTML goes (the renderer prints it as text), and
 * links to other files in the repo point at the forge. Code is left as it is.
 */
export function repoMarkdown(
  text: string,
  repo: { checkout: Pick<LinkedRepo["checkout"], "url" | "forge"> },
  ref: string,
  path: string,
): string {
  const link = (target: string) => {
    if (!target || /^([a-z][a-z\d+.-]*:|#|\/\/)/i.test(target)) return target;
    const [file = "", hash] = target.split("#");
    let clean = file;
    try {
      clean = decodeURIComponent(file);
    } catch {
      // Not an encoded path. Use it as it is.
    }
    const url = repoFileUrl(repo, ref, resolve(path, clean));
    return url ? `${url}${hash ? `#${hash}` : ""}` : target;
  };
  const prose = (part: string) =>
    part
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/<a\s[^>]*>([\s\S]*?)<\/a>/gi, (tag: string, inner: string) => {
        const words = inner
          .replace(/<img\s[^>]*>/gi, (image) => attribute(image, "alt"))
          .replace(/<[^>]+>/g, "")
          .trim();
        const href = attribute(tag.slice(0, tag.indexOf(">") + 1), "href");
        return words && href ? `[${words}](${href})` : words;
      })
      .replace(/<img\s[^>]*>/gi, (tag) => {
        const alt = attribute(tag, "alt");
        const src = attribute(tag, "src");
        return alt && src ? `[${alt}](${src})` : "";
      })
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(
        /[ \t]*<\/?(?:p|div|span|center|table|thead|tbody|tr|td|th|picture|source|details|summary|sub|sup|h[1-6]|kbd|strong|em|b|i|ul|ol|li|video)(?:\s[^>]*)?>[ \t]*/gi,
        " ",
      )
      // An image wrapped in a link: keep the link.
      .replace(/\[!\[([^\]]*)\]\([^)]*\)\]\(/g, (_, alt: string) => `[${alt || "image"}](`)
      .replace(/!\[([^\]]*)\]\(/g, (_, alt: string) => `[${alt || "image"}](`)
      .replace(
        /(\[[^\]]*\]\()([^)\s]+)((?:\s+"[^"]*")?\))/g,
        (_, open: string, target: string, close: string) => `${open}${link(target)}${close}`,
      )
      .replace(/^[ \t]+$/gm, "")
      .replace(/\n{3,}/g, "\n\n");
  return text
    .split(/(^```[\s\S]*?^```[^\n]*$|`[^`\n]+`)/m)
    .map((part, index) => (index % 2 ? part : prose(part)))
    .join("")
    .trim();
}
