/**
 * One-line plain text from an agent's markdown, for previews in cards, rows and tooltips:
 * no heading marks, emphasis, code fences, links, quotes, list bullets or table pipes.
 * "## Summary\nI looked at **it**." → "Summary: I looked at it."
 */
export function previewText(markdown: string | undefined | null, max?: number): string {
  if (!markdown) return "";
  const lines: string[] = [];
  for (const raw of markdown.replace(/\r\n?/g, "\n").split("\n")) {
    let line = raw.trim();
    if (!line) continue;
    // Fences, rules and table separator rows carry no words.
    if (/^(`{3,}|~{3,})/.test(line)) {
      line = line.replace(/^(`{3,}|~{3,})\S*/, "").trim();
      if (!line) continue;
    }
    if (/^([-*_]\s*){3,}$/.test(line)) continue;
    if (/^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$/.test(line)) continue;
    let heading = false;
    // A long "## Summary I looked at…" is a heading and its text already folded onto one line.
    if (line.length > 48) line = line.replace(/^#{1,6}\s+([A-Z][\w-]*)\s+(?=[A-Z])/, "$1: ");
    line = line
      .replace(/^(>\s*)+/, "")
      .replace(/^#{1,6}\s+/, () => {
        heading = true;
        return "";
      })
      .replace(/\s+#+$/, "")
      .replace(/^[-*+]\s+\[[ xX]\]\s+/, "")
      .replace(/^[-*+•]\s+/, "")
      .replace(/^\d+[.)]\s+/, "");
    if (line.includes("|")) {
      const cells = line
        .replace(/^\|/, "")
        .replace(/\|$/, "")
        .split("|")
        .map((cell) => cell.trim())
        .filter(Boolean);
      if (cells.length > 1) line = cells.join(" · ");
    }
    line = inline(line);
    if (!line) continue;
    lines.push(heading && !/[.:!?]$/.test(line) ? `${line}:` : line);
  }
  let text = lines.join(" ").replace(/\s+/g, " ").trim();
  // A heading with nothing after it keeps no dangling colon.
  text = text.replace(/:$/, "");
  if (max && text.length > max) text = `${text.slice(0, max - 1).trimEnd()}…`;
  return text;
}

function inline(text: string): string {
  return (
    text
      // Text already folded onto one line (a clipped preview) keeps its marks inline.
      .replace(/(^|\s)#{1,6}\s+(?=\S)/g, "$1")
      .replace(/:\s+[-*+•]\s+(?=\S)/g, ": ")
      .replace(/\s[*+•]\s+(?=\S)/g, " ")
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/<(https?:\/\/[^>\s]+)>/g, "$1")
      .replace(/`+([^`]+?)`+/g, "$1")
      .replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, "$2")
      .replace(/~~(?=\S)(.+?)(?<=\S)~~/g, "$1")
      .replace(/(^|[\s([{"'])\*(?=\S)([^*]+?)(?<=\S)\*(?=$|[\s)\]}.,;:!?"'])/g, "$1$2")
      .replace(/(^|[\s([{"'])_(?=\S)([^_]+?)(?<=\S)_(?=$|[\s)\]}.,;:!?"'])/g, "$1$2")
      // Marks left unbalanced by a clipped preview.
      .replace(/\*\*|__|`/g, "")
      .trim()
  );
}
