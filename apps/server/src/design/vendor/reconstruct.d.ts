type Pixels = { data: Uint8ClampedArray; width: number; height: number };
type HullVertex = Record<"x" | "y" | "z" | "u" | "v" | "nx" | "ny" | "nz", number> & {
  back: boolean;
};
export function enhanceRgba(data: Uint8ClampedArray, width: number, height: number): void;
export function cutoutRgba(
  data: Uint8ClampedArray,
  width: number,
  height: number,
): { subjectRatio: number; confidence: "high" | "low"; usedExistingAlpha: boolean };
export function buildPhotoHull(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  opts?: {
    faces?: number;
    depth?: number;
    side?: Pixels;
    sideFacing?: "left" | "right";
    flatBase?: boolean;
  },
): {
  contour: { x: number; y: number }[];
  verts: HullVertex[];
  faces: [number, number, number][];
  confidence: "high" | "low";
  depthFrom: string;
};
export function paintPhotoHull(
  ctx: CanvasRenderingContext2D,
  hull: ReturnType<typeof buildPhotoHull>,
  cam?: { yaw?: number; pitch?: number; zoom?: number; wireframe?: boolean },
): void;
