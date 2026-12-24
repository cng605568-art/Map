/**
 * Fixed-point geometry primitives.
 *
 * The paint engine works on integers (1 unit = 1e-7 degrees, about 1 cm) so that every
 * orientation test can be exact. Floating-point predicates are what make polygon clippers
 * crash or leave slivers; exact ones let the overlay stay both simple and robust.
 */

/** Units per degree. Round-trips exactly: `Math.round((n / SCALE) * SCALE) === n`. */
export const SCALE = 1e7;

/** Same sphere as Turf, so areas agree with `turf.area`. */
export const EARTH_RADIUS_KM = 6371.0088;

export const LNG_LIMIT = 180 * SCALE;

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** A closed loop with its interior on the left. Immutable, so it can be shared freely. */
export interface Ring extends Readonly<Bounds> {
  /** x0, y0, x1, y1, ... The first vertex is not repeated at the end. */
  readonly c: Int32Array;
  /** Twice the signed planar area in units²: positive for outers, negative for holes. */
  readonly area2: number;
}

/** Outers and holes in one flat list. Winding alone says which is which. */
export type Region = readonly Ring[];

export const EMPTY_REGION: Region = [];

/** Below this magnitude, products of (half-)integers are exact in a double. */
const EXACT_LIMIT = 2 ** 51;

/** Exact cross product `a × b` of integer or half-integer vectors. */
export function cross(ax: number, ay: number, bx: number, by: number): number {
  const p = ax * by;
  const q = ay * bx;
  const d = p - q;
  if (p < EXACT_LIMIT && p > -EXACT_LIMIT && q < EXACT_LIMIT && q > -EXACT_LIMIT) return d;
  // Far above the rounding error the double result is safe to use as it stands.
  const doubt = (Math.abs(p) + Math.abs(q)) * 1e-9;
  if (d > doubt || d < -doubt) return d;
  const exact =
    BigInt(Math.round(ax * 2)) * BigInt(Math.round(by * 2)) -
    BigInt(Math.round(ay * 2)) * BigInt(Math.round(bx * 2));
  return Number(exact) / 4;
}

export function toUnits(degrees: number): number {
  return Math.round(degrees * SCALE);
}

/** Wraps interleaved vertices, measuring bounds and area once. */
export function makeRing(c: Int32Array): Ring {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let area2 = 0;
  const n = c.length;
  const ox = n > 0 ? c[0]! : 0;
  const oy = n > 0 ? c[1]! : 0;
  let px = n > 0 ? c[n - 2]! - ox : 0;
  let py = n > 0 ? c[n - 1]! - oy : 0;
  for (let i = 0; i < n; i += 2) {
    const x = c[i]!;
    const y = c[i + 1]!;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    const qx = x - ox;
    const qy = y - oy;
    area2 += px * qy - py * qx;
    px = qx;
    py = qy;
  }
  return { c, minX, minY, maxX, maxY, area2 };
}

export function reverseRing(ring: Ring): Ring {
  const { c } = ring;
  const n = c.length;
  const out = new Int32Array(n);
  for (let i = 0; i < n; i += 2) {
    out[i] = c[n - 2 - i]!;
    out[i + 1] = c[n - 1 - i]!;
  }
  return { ...ring, c: out, area2: -ring.area2 };
}

export function boundsOf(rings: readonly Bounds[]): Bounds {
  const out = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const r of rings) {
    if (r.minX < out.minX) out.minX = r.minX;
    if (r.minY < out.minY) out.minY = r.minY;
    if (r.maxX > out.maxX) out.maxX = r.maxX;
    if (r.maxY > out.maxY) out.maxY = r.maxY;
  }
  return out;
}

export function boundsOverlap(a: Bounds, b: Bounds): boolean {
  return a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
}

/**
 * Winding number of a ring around a point (1 inside an outer, -1 inside a hole),
 * or `null` when the point lies exactly on the ring.
 */
export function windingOf(ring: Ring, x: number, y: number): number | null {
  if (x < ring.minX || x > ring.maxX || y < ring.minY || y > ring.maxY) return 0;
  const { c } = ring;
  const n = c.length;
  let winding = 0;
  let ax = c[n - 2]!;
  let ay = c[n - 1]!;
  for (let i = 0; i < n; i += 2) {
    const bx = c[i]!;
    const by = c[i + 1]!;
    const up = ay <= y && by > y;
    if (up || (by <= y && ay > y)) {
      // Only edges reaching right of the point can cross the ray towards +x.
      if (ax >= x || bx >= x) {
        const side = cross(bx - ax, by - ay, x - ax, y - ay);
        if (side === 0) return null;
        if (up ? side > 0 : side < 0) winding += up ? 1 : -1;
      }
    } else if (ay === y && by === y && (ax <= x ? bx >= x : bx <= x)) {
      return null;
    }
    if (bx === x && by === y) return null;
    ax = bx;
    ay = by;
  }
  return winding;
}

/**
 * Whether a point off the boundary lies inside the region. The point may sit on a spur that
 * rounding collapsed: its two opposite edges are then counted alike and cancel out.
 */
export function regionContains(region: Region, x: number, y: number): boolean {
  let winding = 0;
  for (const { c, minY, maxX, maxY } of region) {
    if (y < minY || y > maxY || x > maxX) continue;
    const n = c.length;
    let ax = c[n - 2]!;
    let ay = c[n - 1]!;
    for (let i = 0; i < n; i += 2) {
      const bx = c[i]!;
      const by = c[i + 1]!;
      if (ay <= y !== by <= y && (ax >= x || bx >= x)) {
        const side = cross(bx - ax, by - ay, x - ax, y - ay);
        if (by > y ? side >= 0 : side <= 0) winding += by > y ? 1 : -1;
      }
      ax = bx;
      ay = by;
    }
  }
  return winding > 0;
}

const RAD = Math.PI / 180 / SCALE;
const AREA_FACTOR = (EARTH_RADIUS_KM * EARTH_RADIUS_KM * RAD) / 2;

/** Sine of a latitude in units: the only trigonometry spherical area needs. */
export function sinLat(y: number): number {
  return Math.sin(y * RAD);
}

/**
 * Spherical area swept by one directed edge, km². Summed over a closed loop it is the
 * enclosed area; summed over just the edges an operation adds and removes it is the
 * change in area, which is what keeps casualty accounting cheap.
 */
export function edgeAreaKm2(ax: number, sinA: number, bx: number, sinB: number): number {
  return (ax - bx) * (sinA + sinB) * AREA_FACTOR;
}

export function ringAreaKm2(ring: Ring): number {
  const { c } = ring;
  const n = c.length;
  if (n < 6) return 0;
  let total = 0;
  let ax = c[n - 2]!;
  let sinA = sinLat(c[n - 1]!);
  for (let i = 0; i < n; i += 2) {
    const bx = c[i]!;
    const sinB = sinLat(c[i + 1]!);
    total += edgeAreaKm2(ax, sinA, bx, sinB);
    ax = bx;
    sinA = sinB;
  }
  return total;
}

export function regionAreaKm2(region: Region): number {
  let total = 0;
  for (const ring of region) total += ringAreaKm2(ring);
  return total;
}

const KM_PER_UNIT = EARTH_RADIUS_KM * RAD;
const SLIVER_AREA_KM2 = 0.02;
const SLIVER_WIDTH_KM = 0.015;

/** Too small or too thin to be land: left over where two almost equal borders cross. */
export function isSliver(ring: Ring): boolean {
  const cosLat = Math.cos(((ring.minY + ring.maxY) / 2) * RAD);
  const km2 = (Math.abs(ring.area2) / 2) * KM_PER_UNIT * KM_PER_UNIT * cosLat;
  if (km2 < SLIVER_AREA_KM2) return true;
  // A 15 m wide strip would have to run over 1300 km to exceed 20 km².
  if (km2 > 20) return false;
  const { c } = ring;
  const n = c.length;
  let perimeter = 0;
  let ax = c[n - 2]!;
  let ay = c[n - 1]!;
  for (let i = 0; i < n; i += 2) {
    const bx = c[i]!;
    const by = c[i + 1]!;
    perimeter += Math.hypot((bx - ax) * cosLat, by - ay);
    ax = bx;
    ay = by;
  }
  return (2 * km2) / (perimeter * KM_PER_UNIT) < SLIVER_WIDTH_KM;
}
