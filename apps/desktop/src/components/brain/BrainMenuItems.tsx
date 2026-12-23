import { MenuItem } from "@/components/layout/OverflowMenu";
import { api } from "@/lib/api";
import { askAlert } from "@/lib/dialog";
import { useStore } from "@/state/store";

/** Brain's topbar menu: things you do to all of it, rarely. */
export function BrainMenuItems() {
  const { state, dispatch } = useStore();
  const paused = state.config?.brain?.ingestPaused === true;

  async function run(call: () => Promise<void>): Promise<void> {
    try {
      await call();
    } catch (err) {
      await askAlert({
        title: "Brain",
        body: err instanceof Error ? err.message : "That did not work",
      });
    }
  }

  return (
    <>
      <MenuItem
        onClick={() =>
          void run(async () => {
            const next = await api.brainIngest(!paused);
            if (state.config)
              dispatch({ type: "config", config: { ...state.config, brain: next.brain } });
          })
        }
      >
        {paused ? "Resume learning" : "Pause learning"}
      </MenuItem>
      <MenuItem
        disabled={state.brain?.empty !== false}
        onClick={() =>
          void run(async () => {
            const next = await api.brainExport();
            await askAlert({
              title: "Brain exported",
              body: next.path ? `Saved to ${next.path}` : "Saved.",
            });
          })
        }
      >
        Export
      </MenuItem>
    </>
  );
}
