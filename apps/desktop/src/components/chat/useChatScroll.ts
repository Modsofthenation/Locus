import {
  useRef,
  useState,
  useCallback,
  useEffect,
  useLayoutEffect,
  type UIEvent,
  type RefObject,
} from "react";
import { jumpRequests, positions } from "@/lib/chatWorkspace";
import {
  followAfterScroll,
  INTENT_SETTLE_MS,
  isStuckToBottom,
  observeScrollUpIntent,
  pinThreadToLatest,
  REPIN_BOTTOM_PX,
  schedulePinThreadToLatest,
  type ScrollSample,
} from "@/lib/threadScroll";

export function useChatScroll(
  thread: RefObject<HTMLDivElement | null>,
  sessionId: string | undefined,
  setJumpId: (id: string) => void,
) {
  const [progress, setProgress] = useState(100);
  const stickToBottom = useRef(true);
  const [showJump, setShowJump] = useState(false);
  const intentCheck = useRef(0);
  /** Rows painted when the reader scrolled away, for "Jump to latest · N new". */
  const [unpinnedAt, setUnpinnedAt] = useState<number | null>(null);
  const clusterCount = useRef(0);
  const lastScroll = useRef<ScrollSample | null>(null);
  const unpinThread = useCallback(() => {
    window.clearTimeout(intentCheck.current);
    if (!stickToBottom.current) return;
    stickToBottom.current = false;
    setShowJump(true);
    setUnpinnedAt(clusterCount.current);
  }, []);
  /**
   * Scroll-up intent (wheel, touch, keys) stops following at once, so the next pin cannot
   * pull the thread back down, but Jump to latest waits for the thread to actually move off
   * the bottom. Intent that moved nothing (a thread that does not overflow, a trackpad's
   * zero-length nudge, a key that scrolled an inner block) resumes following.
   */

  const onScrollUpIntent = useCallback(() => {
    const el = thread.current;
    if (!el || !stickToBottom.current) return;
    stickToBottom.current = false;
    setUnpinnedAt(clusterCount.current);
    const top = el.scrollTop;
    window.clearTimeout(intentCheck.current);
    intentCheck.current = window.setTimeout(() => {
      if (stickToBottom.current || thread.current !== el) return;
      if (Math.abs(el.scrollTop - top) > 1) return;
      stickToBottom.current = true;
      setShowJump(false);
      setUnpinnedAt(null);
      pinThreadToLatest(el);
    }, INTENT_SETTLE_MS);
  }, [thread]);
  useEffect(() => () => window.clearTimeout(intentCheck.current), []);
  const onThreadScroll = useCallback(
    (event: UIEvent<HTMLDivElement>) => {
      const el = event.currentTarget;
      setProgress(
        Math.round((100 * el.scrollTop) / Math.max(1, el.scrollHeight - el.clientHeight)),
      );
      const sample = {
        scrollTop: el.scrollTop,
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
      };
      const follow = followAfterScroll(stickToBottom.current, lastScroll.current, sample);
      lastScroll.current = sample;
      if (!follow) {
        // Off the bottom (followAfterScroll follows anywhere within REPIN_BOTTOM_PX); also
        // shows the button once a scroll started by intent has really left the bottom.
        unpinThread();
        setShowJump(true);
        return;
      }
      if (stickToBottom.current) return;
      stickToBottom.current = true;
      setShowJump(false);
      setUnpinnedAt(null);
    },
    [unpinThread],
  );
  function pinToLatest() {
    stickToBottom.current = true;
    setShowJump(false);
    setUnpinnedAt(null);
    pinThreadToLatest(thread.current);
    schedulePinThreadToLatest(thread.current);
  }

  useLayoutEffect(() => {
    window.clearTimeout(intentCheck.current);
    setProgress(100);
    let jumpFrame: number | undefined;
    stickToBottom.current = true;
    lastScroll.current = null;
    setShowJump(false);
    setUnpinnedAt(null);
    const el = thread.current;
    if (sessionId && el) {
      const target = jumpRequests.get(sessionId);
      const offset = positions.get(sessionId);
      if (target) {
        stickToBottom.current = false;
        setShowJump(true);
        jumpFrame = requestAnimationFrame(() => {
          jumpRequests.delete(sessionId);
          setJumpId(target);
        });
      } else if (offset != null) {
        el.scrollTop = offset;
        // A saved offset that lands at the bottom (the thread shrank or stopped overflowing)
        // is the bottom: keep following rather than offer a jump to where the reader is.
        if (isStuckToBottom(el, REPIN_BOTTOM_PX)) positions.delete(sessionId);
        else {
          stickToBottom.current = false;
          setShowJump(true);
        }
      }
    }
    const cancel = stickToBottom.current ? schedulePinThreadToLatest(el) : undefined;
    return () => {
      if (jumpFrame !== undefined) cancelAnimationFrame(jumpFrame);
      cancel?.();
      if (!sessionId || !el) return;
      if (stickToBottom.current) positions.delete(sessionId);
      else positions.set(sessionId, el.scrollTop);
    };
  }, [sessionId, thread, setJumpId]);

  // Scrolling up on purpose stops following before the next pin can pull the thread down.
  useEffect(
    () => observeScrollUpIntent(thread.current, onScrollUpIntent),
    [sessionId, onScrollUpIntent, thread],
  );

  return {
    progress,
    stickToBottom,
    showJump,
    unpinnedAt,
    clusterCount,
    unpinThread,
    onThreadScroll,
    pinToLatest,
  };
}
