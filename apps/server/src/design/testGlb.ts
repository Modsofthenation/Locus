/** Smallest closed mesh as a GLB, for tests. `open` drops one face. */
export function tetrahedronGlb(opts: { open?: boolean; clips?: string[] } = {}): Buffer {
  const points = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]);
  const faces = [0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3].slice(opts.open ? 3 : 0);
  const bin = Buffer.concat([
    Buffer.from(points.buffer),
    Buffer.from(Uint32Array.from(faces).buffer),
  ]);
  const json = JSON.stringify({
    asset: { version: "2.0" },
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 4, type: "VEC3" },
      { bufferView: 1, componentType: 5125, count: faces.length, type: "SCALAR" },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 48 },
      { buffer: 0, byteOffset: 48, byteLength: faces.length * 4 },
    ],
    buffers: [{ byteLength: bin.length }],
    animations: (opts.clips ?? []).map((name) => ({ name })),
  });
  const text = Buffer.from(json.padEnd(Math.ceil(json.length / 4) * 4));
  const head = Buffer.alloc(20);
  head.write("glTF");
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(28 + text.length + bin.length, 8);
  head.writeUInt32LE(text.length, 12);
  head.write("JSON", 16);
  const mid = Buffer.alloc(8);
  mid.writeUInt32LE(bin.length);
  mid.write("BIN\0", 4);
  return Buffer.concat([head, text, mid, bin]);
}
