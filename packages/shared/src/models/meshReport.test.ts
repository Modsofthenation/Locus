import { describe, expect, it } from "vitest";
import {
  formatMeshHealth,
  formatMeshReport,
  inspectGlb,
  meshBuildProblems,
  meshIsWatertight,
  type AssetMeshReport,
} from "./meshReport.js";

const CUBE = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1];
const CUBE_FACES = [
  0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 2, 3, 7, 2, 7, 6, 1, 2, 6, 1, 6, 5, 0, 4, 7,
  0, 7, 3,
];

function glb(points: number[], faces: number[], extra: Record<string, unknown> = {}): Uint8Array {
  const bin = new Uint8Array(points.length * 4 + faces.length * 4);
  bin.set(new Uint8Array(new Float32Array(points).buffer));
  bin.set(new Uint8Array(new Uint32Array(faces).buffer), points.length * 4);
  const json = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: points.length / 3, type: "VEC3" },
      { bufferView: 1, componentType: 5125, count: faces.length, type: "SCALAR" },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: points.length * 4 },
      { buffer: 0, byteOffset: points.length * 4, byteLength: faces.length * 4 },
    ],
    buffers: [{ byteLength: bin.length }],
    ...extra,
  };
  let text = JSON.stringify(json);
  while (text.length % 4) text += " ";
  const out = new Uint8Array(28 + text.length + bin.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, out.length, true);
  view.setUint32(12, text.length, true);
  view.setUint32(16, 0x4e4f534a, true);
  out.set(new TextEncoder().encode(text), 20);
  view.setUint32(20 + text.length, bin.length, true);
  view.setUint32(24 + text.length, 0x004e4942, true);
  out.set(bin, 28 + text.length);
  return out;
}

function measured(bytes: Uint8Array): AssetMeshReport {
  const found = inspectGlb(bytes);
  if (!found.ok) throw new Error(found.error);
  return found.report;
}
const failure = (bytes: Uint8Array) => {
  const found = inspectGlb(bytes);
  return found.ok ? "" : found.error;
};

describe("inspectGlb", () => {
  it("measures a closed cube", () => {
    const report = measured(
      glb(CUBE, CUBE_FACES, {
        nodes: [{ mesh: 0, scale: [2, 1, 1], translation: [9, 0, 0] }],
        animations: [{ name: "walk" }, {}],
      }),
    );
    expect(report).toMatchObject({ verts: 8, faces: 12, openEdges: 0, holes: 0, nonManifold: 0 });
    expect(report.size).toEqual([2, 1, 1]);
    expect(report.clips).toEqual(["walk", "clip-2"]);
    expect(meshIsWatertight(report)).toBe(true);
    expect(formatMeshHealth(report)).toBe("Clean");
    expect(formatMeshReport(report)).toMatch(/faces=12 .*watertight=yes/);
  });

  it("does not call split vertices a hole, but finds real ones", () => {
    const split = CUBE_FACES.flatMap((v) => CUBE.slice(v * 3, v * 3 + 3));
    const order = CUBE_FACES.map((_, i) => i);
    expect(measured(glb(split, order))).toMatchObject({ verts: 36, openEdges: 0, holes: 0 });
    const open = measured(glb(CUBE, CUBE_FACES.slice(12)));
    expect(open).toMatchObject({ openEdges: 8, holes: 2 });
    expect(meshIsWatertight(open)).toBe(false);
    expect(formatMeshHealth(open)).toBe("2 holes");
  });

  it("finds flipped, inside-out, and extra faces", () => {
    const flipped = CUBE_FACES.slice();
    [flipped[0], flipped[1]] = [flipped[1]!, flipped[0]!];
    expect(measured(glb(CUBE, flipped)).flipped).toBe(3);
    expect(measured(glb(CUBE, CUBE_FACES.slice().reverse())).insideOut).toBe(1);
    expect(measured(glb(CUBE, [...CUBE_FACES, 0, 2, 6])).nonManifold).toBeGreaterThan(0);
    expect(measured(glb(CUBE, [...CUBE_FACES, 0, 0, 1])).degenerate).toBe(1);
  });

  it("refuses files that are not a usable model", () => {
    const good = glb(CUBE, CUBE_FACES);
    expect(failure(new TextEncoder().encode("glb"))).toBe("This is not a GLB file.");
    expect(failure(good.subarray(0, good.length - 40))).toMatch(/cut off/);
    expect(failure(glb(CUBE, [0, 1, 99]))).toMatch(/missing vertices/);
    expect(failure(glb(CUBE, CUBE_FACES, { nodes: [{}] }))).toMatch(/no mesh/);
    expect(failure(glb(CUBE, CUBE_FACES, { nodes: [{ mesh: 0, children: [0] }] }))).toMatch(
      /loops/,
    );
    expect(failure(glb([NaN, 0, 0, 1, 0, 0, 0, 1, 0], [0, 1, 2]))).toMatch(/invalid vertex/);
    expect(failure(glb(CUBE, CUBE_FACES, { buffers: [{ uri: "mesh.bin" }] }))).toMatch(
      /separate file/,
    );
    expect(failure(glb(CUBE, CUBE_FACES, { accessors: "x" }))).not.toBe("");
  });

  it("counts compressed meshes without claiming to have checked them", () => {
    const report = measured(
      glb(CUBE, CUBE_FACES, {
        meshes: [
          {
            primitives: [
              {
                attributes: { POSITION: 0 },
                indices: 1,
                extensions: { KHR_draco_mesh_compression: {} },
              },
            ],
          },
        ],
      }),
    );
    expect(report.faces).toBe(12);
    expect(report.openEdges).toBeUndefined();
    expect(meshIsWatertight(report)).toBeUndefined();
    expect(formatMeshHealth(report)).toBe("Not measured");
  });

  it("lists what the build settings ask for and the mesh misses", () => {
    const open = measured(glb(CUBE, CUBE_FACES.slice(6)));
    expect(meshBuildProblems(open, { faces: 8, printable: false, texture: true })).toEqual([]);
    const problems = meshBuildProblems(open, { faces: 4, printable: true, texture: true });
    expect(problems.join("; ")).toMatch(/10 faces is over the 4 budget; .*not watertight: 1 hole/);
  });
});
