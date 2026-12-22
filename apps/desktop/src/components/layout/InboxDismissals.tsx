import { inboxDismissalId } from "@/lib/needsYou";
import { rowDismissalIds, updateDismissedInbox, type NeedsYouSummary } from "@/lib/needsYouSummary";
import { useStore } from "@/state/store";

export function InboxDismissals({
  rows,
  dismissed,
  disabled,
}: Pick<NeedsYouSummary, "rows" | "dismissed"> & { disabled?: boolean }) {
  const { state, dispatch } = useStore();

  function update(hide: boolean) {
    const ids = hide ? rows.map(inboxDismissalId) : dismissed.flatMap(rowDismissalIds);
    dispatch({
      type: "dismissedInbox",
      // The whole state, not this mode's rows, so other product modes keep their dismissals.
      ids: updateDismissedInbox(
        state.dismissedInbox,
        state,
        hide ? { hide: ids } : { restore: ids },
      ),
    });
  }

  return (
    <>
      {rows.length ? (
        <button
          type="button"
          className="btn small ghost"
          disabled={disabled}
          title="Hide current items on this device without resolving them"
          onClick={() => update(true)}
        >
          Dismiss all
        </button>
      ) : null}
      {dismissed.length ? (
        <button
          type="button"
          className="btn small ghost"
          disabled={disabled}
          onClick={() => update(false)}
        >
          Restore dismissed ({dismissed.length})
        </button>
      ) : null}
    </>
  );
}
