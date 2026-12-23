import { useCallback } from "react";
import { loadBrainViewPrefs, saveBrainViewPrefs } from "@/lib/brainViewPrefs";
import { useStore } from "@/state/store";

/** The repo picked in Brain. The sidebar and the pane share it; `null` is every repo. */
export function useBrainRepo(): [string | null, (key: string | null) => void] {
  const { state, dispatch } = useStore();
  const key = state.brainRepoKey === undefined ? loadBrainViewPrefs().repoKey : state.brainRepoKey;
  const pick = useCallback(
    (next: string | null) => {
      saveBrainViewPrefs({ ...loadBrainViewPrefs(), repoKey: next });
      dispatch({ type: "brainRepoKey", key: next });
    },
    [dispatch],
  );
  return [key, pick];
}
