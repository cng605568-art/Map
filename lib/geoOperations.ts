import {
  area,
  circle,
  difference,
  feature,
  featureCollection,
  intersect,
  multiPolygon,
  truncate,
  union,
} from "@turf/turf";
import type { Feature, MultiPolygon, Polygon, Position } from "geojson";
import { MAX_LATITUDE, brushSteps, sweepBetween } from "@/lib/geo/brush";
import { type FrontSides, locateFront } from "@/lib/geo/frontline";
import { toTerritory } from "@/lib/geo/region";
import type { AreaFeature, FactionId, LngLat, Territory, TerritoryMap } from "@/types/war";

/**
 * Pure territory operations on plain GeoJSON, built on Turf 7.
 *
 * Interactive painting does not go through here (see lib/geo/engine.ts: whole-polygon Turf
 * operations take 30-150 ms each). These are the readable reference versions: used for one-off
 * work, as the engine's fallback, and as the yardstick its tests compare against.
 */

/** Anything that can be read as territory. */
export type AreaLike = Polygon | MultiPolygon | AreaFeature | null | undefined;

export type AreaOperation = "union" | "difference" | "intersection";

/** Rings below this are numerical leftovers, not land: 200 m². */
const MIN_RING_KM2 = 0.0002;

/* ------------------------------------------------------------------ */
/* Normalising                                                         */
/* ------------------------------------------------------------------ */

function ringAreaKm2(ring: Position[]): number {
  return area({ type: "Polygon", coordinates: [ring] }) / 1e6;
}

function isUsableRing(ring: Position[]): boolean {
  return ring.length >= 4 && ringAreaKm2(ring) >= MIN_RING_KM2;
}

/**
 * Brings any polygonal input to the form territories are stored in: a MultiPolygon without
 * degenerate rings, or `null` when no land is left (Turf returns `null` for an empty
 * difference, which here means total annexation).
 */
export function normalizeTerritory(input: AreaLike): Territory {
  if (!input) return null;
  const geometry = input.type === "Feature" ? input.geometry : input;
  if (!geometry) return null;
  const polygons = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
  const kept: Position[][][] = [];
  for (const [outer, ...holes] of polygons) {
    if (outer && isUsableRing(outer)) kept.push([outer, ...holes.filter(isUsableRing)]);
  }
  return kept.length > 0 ? { type: "MultiPolygon", coordinates: kept } : null;
}

/* ------------------------------------------------------------------ */
/* Boolean operations                                                  */
/* ------------------------------------------------------------------ */

function run(a: MultiPolygon, b: MultiPolygon, operation: AreaOperation): AreaFeature | null {
  const pair = featureCollection([feature(a), feature(b)]);
  if (operation === "union") return union(pair);
  if (operation === "difference") return difference(pair);
  return intersect(pair);
}

/**
 * `a` united with, reduced by, or limited to `b`. Turf can throw on nearly coincident borders;
 * rounding both sides to about 10 cm settles that, so one retry is made before giving up.
 */
export function combineTerritory(a: AreaLike, b: AreaLike, operation: AreaOperation): Territory {
  const subject = normalizeTerritory(a);
  const clip = normalizeTerritory(b);
  if (!subject) return operation === "union" ? clip : null;
  if (!clip) return operation === "intersection" ? null : subject;
  try {
    return normalizeTerritory(run(subject, clip, operation));
  } catch {
    const round = (g: MultiPolygon) => truncate(g, { precision: 6, coordinates: 2 });
    return normalizeTerritory(run(round(subject), round(clip), operation));
  }
}

export function unionTerritory(territory: AreaLike, addition: AreaLike): Territory {
  return combineTerritory(territory, addition, "union");
}

/** Returns `null` when nothing is left. */
export function subtractTerritory(territory: AreaLike, removed: AreaLike): Territory {
  return combineTerritory(territory, removed, "difference");
}

export function intersectTerritory(territory: AreaLike, limit: AreaLike): Territory {
  return combineTerritory(territory, limit, "intersection");
}

/** Resolves outlines that cross themselves and polygons that overlap one another. */
export function cleanTerritory(territory: AreaLike): Territory {
  return combineTerritory(territory, territory, "union");
}

/**
 * Gives an area to one faction, or to nobody when `factionId` is null, and takes it from every
 * other. Factions that are not affected keep the very same geometry object.
 */
export function assignCountry(
  territories: TerritoryMap,
  factionId: FactionId | null,
  country: AreaLike,
): TerritoryMap {
  const claimed = normalizeTerritory(country);
  if (!claimed) return territories;
  const result: TerritoryMap = {};
  for (const [id, territory] of Object.entries(territories)) {
    if (id === factionId || !territory) result[id] = territory;
    else {
      const overlapping = intersectTerritory(territory, claimed);
      result[id] = overlapping ? subtractTerritory(territory, claimed) : territory;
    }
  }
  if (factionId !== null) {
    result[factionId] = unionTerritory(territories[factionId], claimed);
  }
  return result;
}

/* ------------------------------------------------------------------ */
/* Brush shapes                                                        */
/* ------------------------------------------------------------------ */

/**
 * The area under a round brush. Geodesic, so it is round on the ground and stretches with the
 * map towards the poles. Split in two where it crosses the antimeridian.
 */
export function brushCircle(
  center: Position,
  radiusKm: number,
  steps: number = brushSteps(radiusKm),
): Feature<MultiPolygon> {
  const [lng = 0, lat = 0] = center;
  const round = circle([lng, lat], radiusKm, { steps });
  const ring = round.geometry.coordinates[0] ?? [];
  const fits = ring.every(([x = 0, y = 0]) => Math.abs(x) <= 180 && Math.abs(y) <= MAX_LATITUDE);
  return fits ? multiPolygon([[ring]]) : sweptBrush(center, center, radiusKm);
}

/**
 * Everything the brush covers while moving in a straight line between two pointer positions.
 * Painting only the two circles would leave gaps whenever the pointer outruns the brush.
 */
export function sweptBrush(from: Position, to: Position, radiusKm: number): Feature<MultiPolygon> {
  return multiPolygon(toTerritory(sweepBetween(from, to, radiusKm))?.coordinates ?? []);
}

/* ------------------------------------------------------------------ */
/* Measuring                                                           */
/* ------------------------------------------------------------------ */

export function areaKm2(territory: AreaLike): number {
  return territory ? area(territory) / 1e6 : 0;
}

/**
 * The front nearest to `point`, no further than `searchKm` away, or `null` if there is none.
 * A border between two factions wins over a closer one with neutral land or the sea.
 *
 * `left` and `right` are as seen on a north-up map: `right` is the faction on the right-hand
 * side of the front, or below it when the front is exactly horizontal; `null` means neutral.
 * `normal` points from the front into the `right` side, so a counter for `right` belongs at
 * `nearest + normal * distance` on screen and one for `left` at `nearest - normal * distance`.
 * `angle` (see {@link frontlineAngleAt}) is the front's direction, averaged over its surroundings.
 */
export function frontlineSidesAt(
  territories: TerritoryMap,
  point: LngLat,
  searchKm: number,
): FrontSides | null {
  return locateFront(territories, point, searchKm);
}

/**
 * Direction of the nearest front in degrees for CSS `rotate()`: clockwise from horizontal on a
 * north-up Mercator map, folded into -90..90 so that text along it stays upright.
 */
export function frontlineAngleAt(
  territories: TerritoryMap,
  point: LngLat,
  searchKm: number,
): number | null {
  return locateFront(territories, point, searchKm)?.angle ?? null;
}
