import {
  assetPolyBudgetFaces,
  inspectGlb,
  MAX_ASSET_PACK_FILE_BYTES,
  type AssetBuild,
  type AssetMeshReport,
} from "@locus/shared";

/**
 * Optional image-to-3D server the operator runs. It speaks the `/generate` contract of
 * Hunyuan3D-2's api_server.py: POST JSON with a base64 image, GLB bytes back.
 */
const TIMEOUT_MS = 280_000;

export function imageTo3dUrl(): URL | undefined {
  const raw = process.env.LOCUS_IMAGE_TO_3D_URL?.trim();
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    if (url.pathname === "/") url.pathname = "/generate";
    return url;
  } catch {
    return undefined;
  }
}

async function readCapped(response: Response): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > MAX_ASSET_PACK_FILE_BYTES) throw new Error("The generated model is over 25 MB");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function requestModel(
  photo: Buffer,
  build: AssetBuild,
  signal?: AbortSignal,
): Promise<{ glb: Buffer; report: AssetMeshReport }> {
  const url = imageTo3dUrl();
  if (!url) throw new Error("Set LOCUS_IMAGE_TO_3D_URL to use an image-to-3D server");
  const token = process.env.LOCUS_IMAGE_TO_3D_TOKEN?.trim();
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      redirect: "error",
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({
        image: photo.toString("base64"),
        type: "glb",
        texture: build.texture,
        face_count: assetPolyBudgetFaces(build.polyBudget),
        octree_resolution: build.quality === "flagship" ? 256 : 128,
      }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  } catch (err) {
    if (timeout.aborted) throw new Error("The image-to-3D server took too long");
    throw new Error(`Could not reach the image-to-3D server at ${url.host}`, { cause: err });
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(
      `The image-to-3D server failed (${response.status}).` +
        (build.texture ? " If it was started without texturing, turn Texture off." : ""),
    );
  }
  const glb = await readCapped(response);
  const found = inspectGlb(glb);
  if (!found.ok) throw new Error(`The image-to-3D server returned a bad model: ${found.error}`);
  return { glb, report: found.report };
}
