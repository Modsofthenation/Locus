import { useLayoutEffect, useRef, useState } from "react";

// Coalesce bursts, then drain an append in a handful of frames. Never delay
// replacements, history loads or the final response.
export function useChatStreaming(content: string, streaming: boolean) {
  const [shown, setShown] = useState(content);
  const target = useRef(content);
  const frame = useRef<number | undefined>(undefined);
  const current = useRef(content);
  useLayoutEffect(() => {
    target.current = content;
    function paint() {
      frame.current = undefined;
      const full = target.current;
      const left = full.length - current.current.length;
      let end = current.current.length + Math.max(8, Math.ceil(left / 3));
      if (end >= full.length - 8) end = full.length;
      if (/[\uD800-\uDBFF]/.test(full.charAt(end - 1))) end++;
      current.current = full.slice(0, end);
      setShown(current.current);
      if (end < full.length) frame.current = requestAnimationFrame(paint);
    }
    if (
      !streaming ||
      content.length - current.current.length <= 16 ||
      !content.startsWith(current.current) ||
      content.length - current.current.length > 2000 ||
      typeof requestAnimationFrame === "undefined" ||
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    ) {
      if (frame.current !== undefined) cancelAnimationFrame(frame.current);
      frame.current = undefined;
      current.current = content;
      setShown(content);
    } else if (frame.current === undefined && current.current !== content) {
      frame.current = requestAnimationFrame(paint);
    }
  }, [content, streaming]);
  useLayoutEffect(
    () => () => {
      if (frame.current !== undefined) cancelAnimationFrame(frame.current);
      frame.current = undefined;
    },
    [],
  );
  return streaming && content.startsWith(shown) ? shown : content;
}
