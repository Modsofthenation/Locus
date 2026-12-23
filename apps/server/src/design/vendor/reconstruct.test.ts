import { describe, expect, it } from "vitest";
import { buildPhotoHull, cutoutRgba, paintPhotoHull } from "./reconstruct.js";

type Hull = ReturnType<typeof buildPhotoHull>;
type Pixels = { data: Uint8ClampedArray; width: number; height: number };

/** White photo with a colored subject wherever `inside` says so. */
function photo(width: number, height: number, inside: (x: number, y: number) => boolean): Pixels {
  const data = new Uint8ClampedArray(width * height * 4).fill(250);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      if (inside(x, y)) data.set([200, 40, 30], o);
      data[o + 3] = 255;
    }
  }
  return { data, width, height };
}

/** Edges used by anything but two faces, once seam copies are welded, and the signed volume. */
function solid(hull: Hull) {
  const ids = new Map<string, number>();
  const weld = hull.verts.map((v) => {
    const key = [v.x, v.y, v.z].map((n) => n.toFixed(6)).join();
    if (!ids.has(key)) ids.set(key, ids.size);
    return ids.get(key)!;
  });
  const edges = new Map<string, number>();
  let volume = 0;
  for (const [a, b, c] of hull.faces as [number, number, number][]) {
    const p = hull.verts[a]!;
    const q = hull.verts[b]!;
    const r = hull.verts[c]!;
    volume +=
      (p.x * (q.y * r.z - q.z * r.y) -
        p.y * (q.x * r.z - q.z * r.x) +
        p.z * (q.x * r.y - q.y * r.x)) /
      6;
    for (const [i, j] of [
      [a, b],
      [b, c],
      [c, a],
    ] as const) {
      const key = [weld[i]!, weld[j]!].sort((m, n) => m - n).join();
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
  }
  return { bad: [...edges.values()].filter((n) => n !== 2).length, volume };
}
const range = (hull: Hull, axis: "x" | "y" | "z", rows?: [number, number]) => {
  const list = hull.verts.filter((v) => !rows || (v.y >= rows[0] && v.y <= rows[1]));
  return [Math.min(...list.map((v) => v[axis])), Math.max(...list.map((v) => v[axis]))] as const;
};

const ball = (x: number, y: number) => Math.hypot(x - 100, y - 100) < 60;
// Arms, legs and a hole, so there are thin limbs and two outlines.
const figure = (x: number, y: number) =>
  (Math.hypot(x - 100, y - 40) < 22 ||
    (x > 80 && x < 120 && y > 55 && y < 130) ||
    (x > 40 && x < 160 && y > 66 && y < 80) ||
    (x > 82 && x < 95 && y >= 125 && y < 185) ||
    (x > 105 && x < 118 && y >= 125 && y < 185)) &&
  Math.hypot(x - 100, y - 100) > 10;

describe("photo hull", () => {
  it("is closed and faces outward for round, thin and holed subjects", () => {
    for (const shape of [ball, figure]) {
      for (const faces of [600, 2000, 8000]) {
        const { data, width, height } = photo(200, 200, shape);
        const hull = buildPhotoHull(data, width, height, { faces });
        const { bad, volume } = solid(hull);
        expect(bad).toBe(0);
        expect(volume).toBeGreaterThan(0);
        expect(hull.faces.length).toBeLessThanOrEqual(faces);
        expect(hull.faces.length).toBeGreaterThan(faces * 0.4);
      }
    }
  });

  it("is round rather than a slab, and thin limbs stay thin", () => {
    const round = photo(200, 200, ball);
    const [back, front] = range(buildPhotoHull(round.data, 200, 200), "z");
    expect(front).toBeCloseTo(-back, 5);
    expect(front).toBeGreaterThan(0.2);
    const person = photo(200, 200, figure);
    const hull = buildPhotoHull(person.data, 200, 200);
    const legs = range(hull, "z", [-0.45, -0.3])[1];
    const body = range(hull, "z", [0, 0.2])[1];
    expect(legs).toBeLessThan(body * 0.6);
  });

  it("takes depth from the side photo", () => {
    const front = photo(200, 200, ball);
    // Seen from the side the subject is a thin plate with a bump low on its front (right).
    const side = photo(
      200,
      200,
      (x, y) => y > 40 && y < 160 && x > 90 && x < (y > 120 ? 150 : 110),
    );
    cutoutRgba(side.data, 200, 200);
    const hull = buildPhotoHull(front.data, 200, 200, { side });
    expect(hull.depthFrom).toBe("side photo");
    expect(solid(hull).bad).toBe(0);
    const depth = (rows: [number, number]) => {
      const [lo, hi] = range(hull, "z", rows);
      return hi - lo;
    };
    expect(depth([0.1, 0.3])).toBeLessThan(0.22);
    expect(depth([-0.4, -0.3])).toBeGreaterThan(0.4);
    const mirrored = buildPhotoHull(photo(200, 200, ball).data, 200, 200, {
      side,
      sideFacing: "left",
    });
    expect(range(mirrored, "z")[0]).toBeCloseTo(-range(hull, "z")[1], 2);
  });

  it("flattens the base for printing without opening the mesh", () => {
    const { data } = photo(200, 200, ball);
    const hull = buildPhotoHull(data, 200, 200, { flatBase: true });
    const floor = range(hull, "y")[0];
    expect(hull.verts.filter((v) => v.y === floor).length).toBeGreaterThan(10);
    expect(solid(hull).bad).toBe(0);
  });

  it("follows the subject, not the frame", () => {
    const { data } = photo(200, 200, ball);
    const hull = buildPhotoHull(data, 200, 200);
    expect(hull.confidence).toBe("high");
    const xs = hull.contour.map((p) => p.x);
    expect(Math.min(...xs)).toBeGreaterThan(36);
    expect(Math.max(...xs)).toBeLessThan(164);
    expect(typeof paintPhotoHull).toBe("function");
  });
});
