import { useState, useEffect, type RefObject } from "react";
import { showErrorNotice, showNotice } from "@/lib/notice";
import {
  SWARM_CLIP_MS,
  clipFileName,
  recordCanvas,
  saveClip,
  type CanvasClip,
} from "@/lib/swarmRecord";
export function useSwarmRecording(canvasRef: RefObject<HTMLCanvasElement | null>) {
  const [recording, setRecording] = useState<{ stop: () => void; until: number } | null>(null);
  // A clip outlives neither the swarm nor Home.
  useEffect(() => () => recording?.stop(), [recording]);

  const record = () => {
    const canvas = canvasRef.current;
    if (!canvas || recording) return;
    let clip: CanvasClip;
    try {
      clip = recordCanvas(canvas, SWARM_CLIP_MS);
    } catch (err) {
      showErrorNotice(err, "Could not record the swarm");
      return;
    }
    setRecording({ stop: clip.stop, until: Date.now() + SWARM_CLIP_MS });
    void clip.done
      .then((blob) => {
        if (!blob.size) throw new Error("The clip came out empty");
        saveClip(blob, clipFileName(blob.type));
        showNotice("Saved a swarm clip to your downloads");
      })
      .catch((err: unknown) => showErrorNotice(err, "Could not record the swarm"))
      .finally(() => setRecording(null));
  };

  return { recording, record };
}
