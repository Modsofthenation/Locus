import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { GameCompareView } from "./GameCompareView";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("replays one run on both versions once both are ready and keeps the final stats", () => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() =>
    root.render(
      <GameCompareView
        before={{ html: "<p>1</p>" }}
        after={{ html: "<p>2</p>" }}
        labels={{ before: "Before", after: "After" }}
        run={{ seed: 5, tape: ["Space@0+40"] }}
        onClose={() => undefined}
      />,
    ),
  );
  const frames = [...host.querySelectorAll("iframe")];
  const posts = frames.map((frame) => vi.spyOn(frame.contentWindow!, "postMessage"));
  const send = (index: number, data: Record<string, unknown>) =>
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", { data, source: frames[index]!.contentWindow }),
      );
    });
  const replays = (index: number) =>
    posts[index]!.mock.calls.filter(
      (call) => (call[0] as { type?: string }).type === "locus-game-replay",
    );
  send(0, { type: "locus-game-errors", errors: [] });
  expect(replays(0)).toHaveLength(0);
  send(1, { type: "locus-game-errors", errors: ["boom"] });
  expect(replays(0)).toHaveLength(1);
  expect(replays(1)[0]![0]).toMatchObject({ tape: ["Space@0+40"], seed: 5, reset: true });
  send(1, { type: "locus-game-replay-done", stats: { score: 2 } });
  send(1, { type: "locus-game-stats", stats: { score: 99 } });
  const captions = [...host.querySelectorAll("figcaption")].map((node) => node.textContent);
  expect(captions[1]).toContain("score 2");
  expect(captions[1]).toContain("boom");
  act(() => root.unmount());
  host.remove();
});
