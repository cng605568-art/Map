import type { MultiPolygon, Polygon, Position } from "geojson";
import type { Territory } from "@/types/war";
import { type Region, type Ring, SCALE, makeRing, reverseRing, toUnits } from "./fixed";

/**
 * Polygons as two transferable buffers. Structured-cloning nested position arrays takes
 * several milliseconds for a large country; moving a buffer takes none.
 */
export interface PackedPolygons {
  /** All rings back to back in grid units, without closing vertices. */
  coords: Int32Array<ArrayBuffer>;
  /** Vertices per ring. Negative marks a hole in the closest outer before it. */
  rings: Int32Array<ArrayBuffer>;
}

export function buffersOf(packed: PackedPolygons): ArrayBuffer[] {
  return [packed.coords.buffer, packed.rings.buffer];
}

/** Rounds a GeoJSON ring to the grid, dropping the closing vertex and any repeats. */
function readRing(positions: readonly Position[], hole: boolean): Ring | null {
  const c = new Int32Array(positions.length * 2);
  let n = 0;
  for (const position of positions) {
    const lng = position[0];
    const lat = position[1];
    if (lng === undefined || lat === undefined || !Number.isFinite(lng) || !Number.isFinite(lat)) {
      continue;
    }
    const x = toUnits(Math.min(180, Math.max(-180, lng)));
    const y = toUnits(Math.min(90, Math.max(-90, lat)));
    if (n > 0 && c[n - 2] === x && c[n - 1] === y) continue;
    c[n] = x;
    c[n + 1] = y;
    n += 2;
  }
  while (n >= 4 && c[0] === c[n - 2] && c[1] === c[n - 1]) n -= 2;
  if (n < 6) return null;
  const ring = makeRing(c.slice(0, n));
  if (ring.area2 === 0) return null;
  return ring.area2 > 0 === hole ? reverseRing(ring) : ring;
}

/** Reads GeoJSON polygons onto the grid, outers counter-clockwise and holes clockwise. */
export function readPolygons(geometry: Polygon | MultiPolygon | null | undefined): Ring[][] {
  if (!geometry) return [];
  const source = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
  const polygons: Ring[][] = [];
  for (const [outerPositions, ...holePositions] of source) {
    const outer = outerPositions && readRing(outerPositions, false);
    if (!outer) continue;
    const polygon = [outer];
    for (const positions of holePositions) {
      const hole = readRing(positions, true);
      if (hole) polygon.push(hole);
    }
    polygons.push(polygon);
  }
  return polygons;
}

export function packPolygons(polygons: readonly (readonly Ring[])[]): PackedPolygons {
  let vertices = 0;
  let ringCount = 0;
  for (const polygon of polygons) {
    ringCount += polygon.length;
    for (const ring of polygon) vertices += ring.c.length;
  }
  const coords = new Int32Array(vertices);
  const rings = new Int32Array(ringCount);
  let at = 0;
  let r = 0;
  for (const polygon of polygons) {
    polygon.forEach((ring, i) => {
      coords.set(ring.c, at);
      at += ring.c.length;
      rings[r] = (i === 0 ? 1 : -1) * (ring.c.length / 2);
      r += 1;
    });
  }
  return { coords, rings };
}

export function packGeometry(geometry: Polygon | MultiPolygon | null | undefined): PackedPolygons {
  return packPolygons(readPolygons(geometry));
}

export function unpackPolygons(packed: PackedPolygons): Ring[][] {
  const polygons: Ring[][] = [];
  let at = 0;
  for (const count of packed.rings) {
    const length = Math.abs(count) * 2;
    const ring = makeRing(packed.coords.slice(at, at + length));
    at += length;
    if (count > 0) polygons.push([ring]);
    else polygons[polygons.length - 1]?.push(ring);
  }
  return polygons;
}

/** Turns buffers into GeoJSON without building rings in between: this runs every frame. */
export function unpackTerritory({ coords, rings }: PackedPolygons): Territory {
  if (rings.length === 0) return null;
  const polygons: Position[][][] = [];
  let at = 0;
  for (const count of rings) {
    const n = Math.abs(count);
    const ring: Position[] = new Array<Position>(n + 1);
    for (let i = 0; i < n; i += 1) {
      ring[i] = [coords[at]! / SCALE, coords[at + 1]! / SCALE];
      at += 2;
    }
    const first = ring[0]!;
    ring[n] = [first[0]!, first[1]!];
    if (count > 0) polygons.push([ring]);
    else polygons[polygons.length - 1]?.push(ring);
  }
  return { type: "MultiPolygon", coordinates: polygons };
}

/** Whether two regions are the same loops in the same order, whatever objects hold them. */
export function sameRegion(a: Region, b: Region): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let r = 0; r < a.length; r += 1) {
    const p = a[r]!;
    const q = b[r]!;
    if (p === q) continue;
    if (p.area2 !== q.area2 || p.c.length !== q.c.length) return false;
    for (let i = 0; i < p.c.length; i += 1) if (p.c[i] !== q.c[i]) return false;
  }
  return true;
}
