import { isHiddenChatMessage, operatorVisibleText, type ChatMessage } from "@locus/shared";
import { latestTurnOutcome } from "./turnOutcome";
import { categories } from "./chatChecks";

export function suggestedChecks(paths: string[], request = "") {
  const source = paths.filter((p) => !/\.(md|mdx|txt|rst|adoc)$/i.test(p));
  return categories.filter((name) => {
    switch (name) {
      case "Tests":
        return !!source.length || /\btests?\b/i.test(request);
      case "Types":
        return source.some((p) => /\.[cm]?tsx?$/i.test(p)) || /type.?check/i.test(request);
      case "Lint":
        return (
          source.some((p) => /\.(?:[cm]?[jt]sx?|vue|svelte|py)$/i.test(p)) ||
          /\blint\b/i.test(request)
        );
      case "Browser":
        return (
          paths.some((p) => /\.(?:[jt]sx|css|scss|html|vue|svelte)$/i.test(p)) ||
          /\b(browser|playwright|e2e)\b/i.test(request)
        );
      case "Build":
        return (
          /\b(build|compile)\b/i.test(request) ||
          source.some((p) =>
            /(?:^|\/)(?:package\.json|(?:vite|webpack|tsconfig)\.config\.|tsconfig\.json)/i.test(p),
          )
        );
    }
  });
}

export function reviewEvidence(messages: ChatMessage[], id?: string) {
  const end = messages.findIndex((m) => m.id === id);
  if (end < 0) return [];
  const rows = messages.slice(0, end + 1).filter((m) => !isHiddenChatMessage(m));
  let start = rows.length - 1;
  while (start >= 0 && (rows[start]?.role !== "user" || rows[start]?.steer)) start--;
  if (start < 0) return [];
  const turn = rows.slice(start);
  const outcome = latestTurnOutcome({ messages: turn, status: "idle" });
  const dialogue = (list: ChatMessage[]) =>
    list
      .filter((m) => m.role === "user" || m.role === "assistant")
      .map((m) => m.role + " · " + operatorVisibleText(m.role, m.content))
      .join("\n");
  return [
    {
      label: "Original request and guidance",
      text: dialogue(turn.filter((m) => m.role === "user")),
    },
    {
      label: "Changed paths and recorded patches",
      text: outcome?.files.length
        ? JSON.stringify(
            { paths: outcome.files.map((f) => f.path), patches: outcome.patches },
            null,
            2,
          )
        : "",
    },
    {
      label: "Check results",
      text:
        outcome?.checks
          ?.map((c) =>
            [c.outdated ? "Outdated" : c.passed ? "Passed" : "Failed", c.command, c.output].join(
              "\n",
            ),
          )
          .join("\n\n") ?? "",
    },
    { label: "Conversation through this reply", text: dialogue(rows) },
  ].filter((x) => x.text);
}
