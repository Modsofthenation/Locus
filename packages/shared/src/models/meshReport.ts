/**
 * What a GLB actually contains, read from its bytes. The asset studio and Blender exports used
 * to show whatever the agent reported; these numbers are measured instead.
 */

export type AssetMeshReport = {
  verts: number;
  faces: number;
  /** Width, height, depth in the file's units (glTF uses meters). */
  size: [number, number, number];
  meshes: number;
  materials: number;
  textures: number;
  clips: string[];
  /** Zero-area triangles. */
  degenerate: number;
  /** Textured parts without texture coordinates. */
  missingUvs: number;
  /** Edges used by one triangle, and the closed loops they form. Absent when not measured. */
  openEdges?: number;
  holes?: number;
  /** Edges shared by more than two triangles. */
  nonManifold?: number;
  /** Neighbor triangles that face opposite ways. */
  flipped?: number;
  /** Meshes whose surface faces inward. */
  insideOut?: number;
  /** Why edges were not measured. */
  note?: string;
};

export type GlbInspection = { ok: true; report: AssetMeshReport } | { ok: false; error: string };

/** Edge analysis is skipped above this, so one export cannot stall the server. */
const MAX_EDGE_FACES = 400_000;
const MAX_NODES = 100_000;

type Json = Record<string, unknown>;
type Matrix = number[];

const IDENTITY: Matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

class GlbError extends Error {}

function rows(value: unknown): Json[] {
  return Array.isArray(value)
    ? value.map((row) => (row && typeof row === "object" ? (row as Json) : {}))
    : [];
}

function object(value: unknown): Json {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {};
}

function count(value: unknown, fallback = 0): number {
  if (value === undefined) return fallback;
  if (typeof value === "number" && Number.isInteger(value) && value >= 0) return value;
  throw new GlbError("The GLB contains an invalid number.");
}

function numbers(value: unknown, length: number): number[] | undefined {
  return Array.isArray(value) &&
    value.length === length &&
    value.every((n) => typeof n === "number" && Number.isFinite(n))
    ? (value as number[])
    : undefined;
}

function multiply(a: Matrix, b: Matrix): Matrix {
  const out = new Array<number>(16).fill(0);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      for (let k = 0; k < 4; k++) out[col * 4 + row]! += a[k * 4 + row]! * b[col * 4 + k]!;
    }
  }
  return out;
}

function nodeMatrix(node: Json): Matrix {
  const matrix = numbers(node.matrix, 16);
  if (matrix) return matrix;
  const [tx, ty, tz] = numbers(node.translation, 3) ?? [0, 0, 0];
  const [x, y, z, w] = numbers(node.rotation, 4) ?? [0, 0, 0, 1];
  const [sx, sy, sz] = numbers(node.scale, 3) ?? [1, 1, 1];
  return [
    (1 - 2 * (y! * y! + z! * z!)) * sx!,
    2 * (x! * y! + z! * w!) * sx!,
    2 * (x! * z! - y! * w!) * sx!,
    0,
    2 * (x! * y! - z! * w!) * sy!,
    (1 - 2 * (x! * x! + z! * z!)) * sy!,
    2 * (y! * z! + x! * w!) * sy!,
    0,
    2 * (x! * z! + y! * w!) * sz!,
    2 * (y! * z! - x! * w!) * sz!,
    (1 - 2 * (x! * x! + y! * y!)) * sz!,
    0,
    tx!,
    ty!,
    tz!,
    1,
  ];
}

const COMPONENTS: Record<number, { bytes: number; max: number }> = {
  5120: { bytes: 1, max: 127 },
  5121: { bytes: 1, max: 255 },
  5122: { bytes: 2, max: 32767 },
  5123: { bytes: 2, max: 65535 },
  5125: { bytes: 4, max: 4294967295 },
  5126: { bytes: 4, max: 1 },
};
const WIDTHS: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };

function readChunks(bytes: Uint8Array): { json: Json; bin?: DataView } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 20 || view.getUint32(0, true) !== 0x46546c67) {
    throw new GlbError("This is not a GLB file.");
  }
  if (view.getUint32(4, true) !== 2) throw new GlbError("Only glTF version 2 is supported.");
  const total = view.getUint32(8, true);
  if (total > bytes.byteLength) throw new GlbError("The GLB file is cut off.");
  let json: Json | undefined;
  let bin: DataView | undefined;
  for (let at = 12; at + 8 <= total;) {
    const size = view.getUint32(at, true);
    const type = view.getUint32(at + 4, true);
    if (at + 8 + size > total) throw new GlbError("The GLB file is cut off.");
    const start = bytes.byteOffset + at + 8;
    if (type === 0x4e4f534a && !json) {
      try {
        const text = new TextDecoder().decode(new Uint8Array(bytes.buffer, start, size));
        json = object(JSON.parse(text));
      } catch {
        throw new GlbError("The GLB scene description is not valid JSON.");
      }
    } else if (type === 0x004e4942 && !bin) {
      bin = new DataView(bytes.buffer, start, size);
    }
    at += 8 + size;
  }
  if (!json) throw new GlbError("The GLB has no scene description.");
  return { json, bin };
}

function accessorReader(json: Json, bin: DataView | undefined) {
  const accessors = rows(json.accessors);
  const views = rows(json.bufferViews);
  const buffers = rows(json.buffers);
  const cache = new Map<number, Float64Array | undefined>();
  /** Values of an accessor, or undefined when they are compressed or sparse. */
  return (index: number, width: number): Float64Array | undefined => {
    if (cache.has(index)) return cache.get(index);
    const accessor = accessors[index];
    if (!accessor) throw new GlbError("The GLB points to data that is not there.");
    const items = count(accessor.count);
    const kind = COMPONENTS[count(accessor.componentType)];
    if (!kind || WIDTHS[String(accessor.type)] !== width) {
      throw new GlbError("The GLB stores its mesh in an invalid format.");
    }
    if (accessor.sparse || accessor.bufferView === undefined) {
      cache.set(index, undefined);
      return undefined;
    }
    const source = views[count(accessor.bufferView)];
    if (!source) throw new GlbError("The GLB points to data that is not there.");
    const extensions = object(source.extensions);
    if (extensions.EXT_meshopt_compression || extensions.KHR_meshopt_compression) {
      cache.set(index, undefined);
      return undefined;
    }
    const buffer = count(source.buffer);
    if (buffer !== 0 || buffers[0]?.uri !== undefined || !bin) {
      throw new GlbError(
        "The GLB keeps its mesh in a separate file. Export one self-contained GLB.",
      );
    }
    const stride = count(source.byteStride) || kind.bytes * width;
    const start = count(source.byteOffset) + count(accessor.byteOffset);
    if (items && start + stride * (items - 1) + kind.bytes * width > bin.byteLength) {
      throw new GlbError("The GLB mesh data is cut off.");
    }
    const scale = accessor.normalized ? 1 / kind.max : 1;
    const out = new Float64Array(items * width);
    for (let i = 0; i < items; i++) {
      for (let k = 0; k < width; k++) {
        const at = start + i * stride + k * kind.bytes;
        out[i * width + k] =
          scale *
          (accessor.componentType === 5126
            ? bin.getFloat32(at, true)
            : accessor.componentType === 5125
              ? bin.getUint32(at, true)
              : accessor.componentType === 5123
                ? bin.getUint16(at, true)
                : accessor.componentType === 5122
                  ? bin.getInt16(at, true)
                  : accessor.componentType === 5121
                    ? bin.getUint8(at)
                    : bin.getInt8(at));
      }
    }
    cache.set(index, out);
    return out;
  };
}

type Surface = {
  verts: number;
  faces: number;
  points: number[];
  tris: number[];
  missingUvs: number;
  note?: string;
};

function readMesh(json: Json, mesh: Json, read: ReturnType<typeof accessorReader>): Surface {
  const accessors = rows(json.accessors);
  const materials = rows(json.materials);
  const out: Surface = { verts: 0, faces: 0, points: [], tris: [], missingUvs: 0 };
  for (const primitive of rows(mesh.primitives)) {
    const mode = count(primitive.mode, 4);
    if (mode < 4) continue; // Points and lines have no surface.
    const attributes = object(primitive.attributes);
    if (attributes.POSITION === undefined) continue;
    const position = count(attributes.POSITION);
    const verts = count(accessors[position]?.count);
    const indexed = primitive.indices !== undefined;
    const corners = indexed ? count(accessors[count(primitive.indices)]?.count) : verts;
    out.verts += verts;
    out.faces += mode === 4 ? Math.floor(corners / 3) : Math.max(0, corners - 2);
    const material = object(materials[count(primitive.material, materials.length)]);
    if (
      object(material.pbrMetallicRoughness).baseColorTexture &&
      attributes.TEXCOORD_0 === undefined
    ) {
      out.missingUvs++;
    }
    const compressed = object(primitive.extensions).KHR_draco_mesh_compression;
    const points = compressed ? undefined : read(position, 3);
    const indices = compressed || !indexed ? undefined : read(count(primitive.indices), 1);
    if (!points || (indexed && !indices)) {
      out.note = "The mesh is compressed, so its edges were not checked.";
      continue;
    }
    const base = out.points.length / 3;
    for (const n of points) {
      if (!Number.isFinite(n)) throw new GlbError("The mesh has invalid vertex positions.");
      out.points.push(n);
    }
    const corner = (i: number) => {
      const v = indices ? indices[i]! : i;
      if (v >= verts) throw new GlbError("The mesh has triangles that point to missing vertices.");
      return base + v;
    };
    if (mode === 4) {
      for (let i = 0; i + 2 < corners; i += 3) {
        out.tris.push(corner(i), corner(i + 1), corner(i + 2));
      }
    } else {
      for (let i = 0; i + 2 < corners; i++) {
        if (mode === 6) out.tris.push(corner(0), corner(i + 1), corner(i + 2));
        else if (i % 2) out.tris.push(corner(i + 1), corner(i), corner(i + 2));
        else out.tris.push(corner(i), corner(i + 1), corner(i + 2));
      }
    }
  }
  return out;
}

function boundsOf(points: number[], matrix: Matrix, into: [number[], number[]]): void {
  for (let i = 0; i < points.length; i += 3) {
    for (let axis = 0; axis < 3; axis++) {
      const value =
        matrix[axis]! * points[i]! +
        matrix[4 + axis]! * points[i + 1]! +
        matrix[8 + axis]! * points[i + 2]! +
        matrix[12 + axis]!;
      if (value < into[0][axis]!) into[0][axis] = value;
      if (value > into[1][axis]!) into[1][axis] = value;
    }
  }
}

/** Join vertices that sit in the same place. UV seams and hard edges split them, holes do not. */
function weld(points: number[]): Int32Array {
  const box: [number[], number[]] = [
    [Infinity, Infinity, Infinity],
    [-Infinity, -Infinity, -Infinity],
  ];
  boundsOf(points, IDENTITY, box);
  const diagonal = Math.hypot(...box[1].map((hi, axis) => hi - box[0][axis]!));
  const step = diagonal * 1e-5 || 1;
  const ids = new Map<string, number>();
  const out = new Int32Array(points.length / 3);
  for (let i = 0; i < out.length; i++) {
    const key = [0, 1, 2]
      .map((axis) => Math.round((points[i * 3 + axis]! - box[0][axis]!) / step))
      .join();
    let id = ids.get(key);
    if (id === undefined) {
      id = ids.size;
      ids.set(key, id);
    }
    out[i] = id;
  }
  return out;
}

function inspectEdges({ points, tris }: Surface) {
  const ids = weld(points);
  // Each edge packs how often it runs forward and backward.
  const edges = new Map<number, number>();
  const base = ids.length + 1;
  let degenerate = 0;
  let volume = 0;
  for (let i = 0; i < tris.length; i += 3) {
    const corners = [tris[i]!, tris[i + 1]!, tris[i + 2]!] as const;
    const [a, b, c] = corners.map((v) => ids[v]!) as [number, number, number];
    if (a === b || b === c || c === a) {
      degenerate++;
      continue;
    }
    const [p, q, r] = corners.map((v) => [
      points[v * 3]! - points[0]!,
      points[v * 3 + 1]! - points[1]!,
      points[v * 3 + 2]! - points[2]!,
    ]) as [number[], number[], number[]];
    volume +=
      p[0]! * (q[1]! * r[2]! - q[2]! * r[1]!) -
      p[1]! * (q[0]! * r[2]! - q[2]! * r[0]!) +
      p[2]! * (q[0]! * r[1]! - q[1]! * r[0]!);
    for (const [from, to] of [
      [a, b],
      [b, c],
      [c, a],
    ] as const) {
      const key = from < to ? from * base + to : to * base + from;
      edges.set(key, (edges.get(key) ?? 0) + (from < to ? 1 : 65536));
    }
  }
  let openEdges = 0;
  let nonManifold = 0;
  let flipped = 0;
  const parent = new Map<number, number>();
  const root = (v: number): number => {
    let at = v;
    while (parent.get(at) !== at) at = parent.get(at)!;
    parent.set(v, at);
    return at;
  };
  for (const [key, value] of edges) {
    const forward = value % 65536;
    const uses = forward + Math.floor(value / 65536);
    if (uses > 2) nonManifold++;
    else if (uses === 2 && forward !== 1) flipped++;
    else if (uses === 1) {
      openEdges++;
      const from = Math.floor(key / base);
      const to = key % base;
      if (!parent.has(from)) parent.set(from, from);
      if (!parent.has(to)) parent.set(to, to);
      parent.set(root(from), root(to));
    }
  }
  let holes = 0;
  for (const [v, up] of parent) if (v === up) holes++;
  const insideOut = !openEdges && !flipped && volume < 0 ? 1 : 0;
  return { openEdges, nonManifold, flipped, holes, insideOut, degenerate };
}

/** Validate a GLB and measure its meshes. Never throws. */
export function inspectGlb(bytes: Uint8Array): GlbInspection {
  try {
    const { json, bin } = readChunks(bytes);
    const read = accessorReader(json, bin);
    const nodes = rows(json.nodes);
    const meshes = rows(json.meshes);
    const surfaces = new Map<number, Surface>();
    const report: AssetMeshReport = {
      verts: 0,
      faces: 0,
      size: [0, 0, 0],
      meshes: 0,
      materials: rows(json.materials).length,
      textures: rows(json.textures).length,
      clips: rows(json.animations).map((row, i) =>
        typeof row.name === "string" && row.name.trim() ? row.name.trim() : `clip-${i + 1}`,
      ),
      degenerate: 0,
      missingUvs: 0,
    };
    const box: [number[], number[]] = [
      [Infinity, Infinity, Infinity],
      [-Infinity, -Infinity, -Infinity],
    ];
    const scenes = rows(json.scenes);
    const scene = scenes[count(json.scene)];
    const list = (value: unknown) =>
      Array.isArray(value) ? value.map((index) => count(index)) : [];
    const stack = (scene ? list(scene.nodes) : nodes.map((_, i) => i)).map((index) => ({
      index,
      matrix: IDENTITY,
    }));
    let visited = 0;
    while (stack.length) {
      const { index, matrix } = stack.pop()!;
      if (++visited > MAX_NODES) throw new GlbError("The GLB scene is too large or loops.");
      const node = nodes[index];
      if (!node) throw new GlbError("The GLB points to data that is not there.");
      const world = multiply(matrix, nodeMatrix(node));
      for (const child of list(node.children)) stack.push({ index: child, matrix: world });
      if (node.mesh === undefined) continue;
      const meshIndex = count(node.mesh);
      const mesh = meshes[meshIndex];
      if (!mesh) throw new GlbError("The GLB points to data that is not there.");
      let surface = surfaces.get(meshIndex);
      if (!surface) {
        surface = readMesh(json, mesh, read);
        surfaces.set(meshIndex, surface);
      }
      if (!surface.faces) continue;
      report.meshes++;
      report.verts += surface.verts;
      report.faces += surface.faces;
      report.missingUvs += surface.missingUvs;
      if (surface.note) report.note = surface.note;
      boundsOf(surface.points, world, box);
    }
    if (!report.faces) return { ok: false, error: "The GLB has no mesh in its scene." };
    if (box[0][0] !== Infinity) {
      report.size = box[1].map((hi, axis) => Number((hi - box[0][axis]!).toPrecision(4))) as [
        number,
        number,
        number,
      ];
    }
    let measured = 0;
    for (const surface of surfaces.values()) measured += surface.faces;
    if (!report.note && measured > MAX_EDGE_FACES) {
      report.note = "The mesh is very large, so its edges were not checked.";
    }
    if (!report.note) {
      const sum = { openEdges: 0, holes: 0, nonManifold: 0, flipped: 0, insideOut: 0 };
      for (const surface of surfaces.values()) {
        const found = inspectEdges(surface);
        report.degenerate += found.degenerate;
        for (const key of Object.keys(sum) as (keyof typeof sum)[]) sum[key] += found[key];
      }
      Object.assign(report, sum);
    }
    return { ok: true, report };
  } catch (err) {
    if (err instanceof GlbError) return { ok: false, error: err.message };
    return { ok: false, error: "The GLB could not be read." };
  }
}

/** Closed surfaces that all face outward. Undefined when the edges were not measured. */
export function meshIsWatertight(report: AssetMeshReport): boolean | undefined {
  if (report.openEdges === undefined) return undefined;
  return !report.openEdges && !report.nonManifold && !report.flipped && !report.insideOut;
}

export function formatMeshHealth(report?: AssetMeshReport): string {
  if (!report) return "Not measured";
  const bits: string[] = [];
  const add = (n: number | undefined, one: string, many = `${one}s`) => {
    if (n) bits.push(`${n.toLocaleString("en-US")} ${n === 1 ? one : many}`);
  };
  add(report.holes, "hole");
  add(report.nonManifold, "non-manifold edge");
  add(report.flipped, "flipped edge");
  add(report.insideOut, "inside-out mesh", "inside-out meshes");
  add(report.missingUvs, "part without UVs", "parts without UVs");
  if (bits.length) return bits.join(", ");
  return report.openEdges === undefined ? "Not measured" : "Clean";
}

/** One line for the agent. */
export function formatMeshReport(report: AssetMeshReport): string {
  const parts = [
    `faces=${report.faces}`,
    `verts=${report.verts}`,
    `size=${report.size.join("x")}`,
    `materials=${report.materials}`,
    `textures=${report.textures}`,
    `clips=${report.clips.join(",") || "none"}`,
  ];
  if (report.openEdges !== undefined) {
    parts.push(
      `openEdges=${report.openEdges}`,
      `holes=${report.holes}`,
      `nonManifold=${report.nonManifold}`,
      `watertight=${meshIsWatertight(report) ? "yes" : "no"}`,
    );
  }
  if (report.degenerate) parts.push(`degenerate=${report.degenerate}`);
  if (report.note) parts.push(`(${report.note})`);
  return `measured GLB ${parts.join(" ")}`;
}

/** What the build settings ask for that the exported mesh does not meet. */
export function meshBuildProblems(
  report: AssetMeshReport,
  build: { faces: number; printable: boolean; texture: boolean },
): string[] {
  const problems: string[] = [];
  // The budget is a target, so small overshoot passes.
  if (report.faces > build.faces * 1.25) {
    problems.push(
      `${report.faces.toLocaleString("en-US")} faces is over the ${build.faces.toLocaleString("en-US")} budget`,
    );
  }
  if (report.missingUvs && build.texture) {
    problems.push("a textured part has no UVs, so its texture cannot show");
  }
  if (build.printable && meshIsWatertight(report) === false) {
    problems.push(`Printability is on but the mesh is not watertight: ${formatMeshHealth(report)}`);
  }
  return problems;
}
