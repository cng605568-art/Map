import earcut from "earcut";
import type { Position } from "geojson";
import type { Mesh } from "./types";

const MAX_LATITUDE = 85.051129;

export function worldX(lng: number): number {
  return lng / 360 + 0.5;
}

export function worldY(lat: number): number {
  const phi = (Math.min(MAX_LATITUDE, Math.max(-MAX_LATITUDE, lat)) * Math.PI) / 180;
  return 0.5 - Math.asinh(Math.tan(phi)) / (2 * Math.PI);
}

/** Cuts polygons (outer ring first, rings closed) into triangles. */
export function toMesh(
  polygons: readonly Position[][][],
  toX: (lng: number) => number = worldX,
): Mesh {
  let west = Infinity;
  let east = -Infinity;
  let north = Infinity;
  let south = -Infinity;
  const flat: number[] = [];
  const triangles: number[] = [];

  for (const polygon of polygons) {
    const coords: number[] = [];
    const holes: number[] = [];
    for (const ring of polygon) {
      if (coords.length > 0) holes.push(coords.length / 2);
      // The last point repeats the first.
      for (let i = 0; i < ring.length - 1; i += 1) {
        const x = toX(ring[i]![0]!);
        const y = worldY(ring[i]![1]!);
        west = Math.min(west, x);
        east = Math.max(east, x);
        north = Math.min(north, y);
        south = Math.max(south, y);
        coords.push(x, y);
      }
    }
    const base = flat.length / 2;
    for (const index of earcut(coords, holes, 2)) triangles.push(base + index);
    for (const value of coords) flat.push(value);
  }

  const origin: [number, number] =
    flat.length > 0 ? [(west + east) / 2, (north + south) / 2] : [0.5, 0.5];
  const points = new Float32Array(flat.length);
  for (let i = 0; i < flat.length; i += 2) {
    points[i] = flat[i]! - origin[0];
    points[i + 1] = flat[i + 1]! - origin[1];
  }
  return {
    origin,
    points,
    triangles: Uint32Array.from(triangles),
    west: flat.length > 0 ? west : 0,
    east: flat.length > 0 ? east : 0,
  };
}
