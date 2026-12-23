import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { ASSET_BUILD_DEFAULTS } from "@locus/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { imageTo3dUrl, requestModel } from "./imageTo3d.js";
import { tetrahedronGlb } from "./testGlb.js";

let server: Server | undefined;
afterEach(() => {
  vi.unstubAllEnvs();
  server?.close();
});

async function serve(status: number, body: Buffer) {
  const seen: { path?: string; auth?: string; body?: Record<string, unknown> } = {};
  server = createServer((req, res) => {
    let text = "";
    req.on("data", (chunk) => (text += chunk));
    req.on("end", () => {
      Object.assign(seen, {
        path: req.url,
        auth: req.headers.authorization,
        body: JSON.parse(text),
      });
      res.writeHead(status).end(body);
    });
  });
  await new Promise<void>((done) => server!.listen(0, "127.0.0.1", done));
  vi.stubEnv("LOCUS_IMAGE_TO_3D_URL", `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  return seen;
}

describe("image-to-3D server", () => {
  it("sends the photo and build settings, and measures the model", async () => {
    vi.stubEnv("LOCUS_IMAGE_TO_3D_TOKEN", "secret");
    const seen = await serve(200, tetrahedronGlb());
    const { report } = await requestModel(Buffer.from("photo"), {
      ...ASSET_BUILD_DEFAULTS,
      polyBudget: "2k",
      texture: false,
    });
    expect(report.faces).toBe(4);
    expect(seen).toMatchObject({
      path: "/generate",
      auth: "Bearer secret",
      body: { image: Buffer.from("photo").toString("base64"), texture: false, face_count: 2000 },
    });
  });

  it("explains failures and refuses bad models", async () => {
    await serve(404, Buffer.from("{}"));
    await expect(requestModel(Buffer.from("x"), ASSET_BUILD_DEFAULTS)).rejects.toThrow(
      /failed \(404\).*Texture off/,
    );
    server!.close();
    await serve(200, Buffer.from("<html>"));
    await expect(requestModel(Buffer.from("x"), ASSET_BUILD_DEFAULTS)).rejects.toThrow(
      /bad model: This is not a GLB/,
    );
  });

  it("is off unless a web address is set", () => {
    vi.stubEnv("LOCUS_IMAGE_TO_3D_URL", "");
    expect(imageTo3dUrl()).toBeUndefined();
    vi.stubEnv("LOCUS_IMAGE_TO_3D_URL", "file:///etc/passwd");
    expect(imageTo3dUrl()).toBeUndefined();
  });
});
