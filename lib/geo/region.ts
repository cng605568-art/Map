import type { MultiPolygon, Polygon } from "geojson";
import type { Territory } from "@/types/war";
import { type Region, type Ring, EMPTY_REGION, boundsOf, cross, windingOf } from "./fixed";
import { overlay } from "./overlay";
import { type PackedPolygons, packPolygons, readPolygons, unpackTerritory } from "./transfer";

/**
 * Merges polygons that touch or overlap, such as countries simply listed side by side.
 * Borders shared by two of them disappear.
 */
export function dissolve(polygons: readonly Region[]): Region {
  let region: Region = EMPTY_REGION;
  for (const polygon of polygons) region = overlay(region, polygon, "union").region;
  return region;
}

export function toRegion(geometry: Polygon | MultiPolygon | null | undefined): Region {
  return dissolve(readPolygons(geometry));
}

/** Whether any two edges of the region cross. Touching at vertices is allowed. */
export function hasCrossings(region: Region): boolean {
  let count = 0;
  for (const ring of region) count += ring.c.length / 2;
  if (count < 4) return false;
  const b = boundsOf(region);
  const cols = Math.min(256, Math.ceil(Math.sqrt(count)));
  const cellW = (b.maxX - b.minX + 1) / cols;
  const cellH = (b.maxY - b.minY + 1) / cols;
  const edges = new Int32Array(count * 4);
  const heads = new Int32Array(cols * cols).fill(-1);
  const next: number[] = [];
  const owner: number[] = [];
  const stamp = new Int32Array(count).fill(-1);
  let e = 0;
  for (const { c } of region) {
    const n = c.length;
    for (let i = 0; i < n; i += 2) {
      const j = i + 2 === n ? 0 : i + 2;
      const ax = c[i]!;
      const ay = c[i + 1]!;
      const bx = c[j]!;
      const by = c[j + 1]!;
      const c0 = Math.floor((Math.min(ax, bx) - b.minX) / cellW);
      const c1 = Math.floor((Math.max(ax, bx) - b.minX) / cellW);
      const r0 = Math.floor((Math.min(ay, by) - b.minY) / cellH);
      const r1 = Math.floor((Math.max(ay, by) - b.minY) / cellH);
      for (let r = r0; r <= r1; r += 1) {
        for (let col = c0; col <= c1; col += 1) {
          const cell = r * cols + col;
          for (let link = heads[cell]!; link !== -1; link = next[link]!) {
            const o = owner[link]!;
            if (stamp[o] === e) continue;
            stamp[o] = e;
            const px = edges[4 * o]!;
            const py = edges[4 * o + 1]!;
            const qx = edges[4 * o + 2]!;
            const qy = edges[4 * o + 3]!;
            const s0 = cross(bx - ax, by - ay, px - ax, py - ay);
            const s1 = cross(bx - ax, by - ay, qx - ax, qy - ay);
            if (!((s0 > 0 && s1 < 0) || (s0 < 0 && s1 > 0))) continue;
            const t0 = cross(qx - px, qy - py, ax - px, ay - py);
            const t1 = cross(qx - px, qy - py, bx - px, by - py);
            if ((t0 > 0 && t1 < 0) || (t0 < 0 && t1 > 0)) return true;
          }
          next.push(heads[cell]!);
          owner.push(e);
          heads[cell] = next.length - 1;
        }
      }
      edges[4 * e] = ax;
      edges[4 * e + 1] = ay;
      edges[4 * e + 2] = bx;
      edges[4 * e + 3] = by;
      e += 1;
    }
  }
  return false;
}

function holds(outer: Ring, hole: Ring): boolean {
  const { c } = hole;
  for (let i = 0; i < c.length; i += 2) {
    const winding = windingOf(outer, c[i]!, c[i + 1]!);
    // On the outline: holes may touch their outer, so ask another vertex.
    if (winding !== null) return winding !== 0;
  }
  return true;
}

/** Groups the flat ring list into polygons, outer ring first. */
export function groupPolygons(region: Region): Ring[][] {
  const polygons: Ring[][] = [];
  const holes: Ring[] = [];
  for (const ring of region) {
    if (ring.area2 > 0) polygons.push([ring]);
    else holes.push(ring);
  }
  for (const hole of holes) {
    const candidates = polygons.filter(([outer]) => {
      return (
        outer !== undefined &&
        outer.minX <= hole.minX &&
        outer.maxX >= hole.maxX &&
        outer.minY <= hole.minY &&
        outer.maxY >= hole.maxY
      );
    });
    if (candidates.length > 1) candidates.sort((p, q) => p[0]!.area2 - q[0]!.area2);
    // The innermost outer around the hole owns it; a lone candidate needs no test.
    const owner =
      candidates.length === 1 ? candidates[0] : candidates.find(([outer]) => holds(outer!, hole));
    owner?.push(hole);
  }
  return polygons;
}

export function packRegion(region: Region): PackedPolygons {
  return packPolygons(groupPolygons(region));
}

export function toTerritory(region: Region): Territory {
  return unpackTerritory(packRegion(region));
}
