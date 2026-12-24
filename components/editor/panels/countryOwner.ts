import type { MultiPolygon, Polygon, Position } from "geojson";
import { isInsideArea } from "@/lib/countries";
import type { CountryFeature, FactionId, LngLat, TerritoryMap } from "@/types/war";

/** Longitudes at which a horizontal line at `lat` crosses the rings of one polygon. */
function crossings(rings: readonly Position[][], lat: number): number[] {
  const found: number[] = [];
  for (const ring of rings) {
    for (let i = 1; i < ring.length; i += 1) {
      const [ax = 0, ay = 0] = ring[i - 1] ?? [];
      const [bx = 0, by = 0] = ring[i] ?? [];
      // Half-open on purpose: a vertex exactly on the line is counted once.
      if (ay > lat !== by > lat) found.push(ax + ((lat - ay) / (by - ay)) * (bx - ax));
    }
  }
  return found;
}

function polygonsOf(geometry: Polygon | MultiPolygon): Position[][][] {
  return geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
}

/**
 * A point safely inside the largest part of a country. A centroid will not do:
 * Croatia's and Norway's are close to or outside their own borders.
 */
function interiorPoint(geometry: Polygon | MultiPolygon): LngLat | null {
  let largest: { rings: Position[][]; lat: number; size: number } | null = null;
  for (const rings of polygonsOf(geometry)) {
    let west = Infinity;
    let east = -Infinity;
    let south = Infinity;
    let north = -Infinity;
    for (const [x = 0, y = 0] of rings[0] ?? []) {
      west = Math.min(west, x);
      east = Math.max(east, x);
      south = Math.min(south, y);
      north = Math.max(north, y);
    }
    const size = (east - west) * (north - south);
    if (!largest || size > largest.size) largest = { rings, lat: (south + north) / 2, size };
  }
  if (!largest) return null;

  const xs = crossings(largest.rings, largest.lat).sort((a, b) => a - b);
  let best: { lng: number; width: number } | null = null;
  for (let i = 1; i < xs.length; i += 2) {
    const from = xs[i - 1] ?? 0;
    const to = xs[i] ?? 0;
    if (!best || to - from > best.width) best = { lng: (from + to) / 2, width: to - from };
  }
  return best && [best.lng, largest.lat];
}

const probes = new WeakMap<CountryFeature, LngLat | null>();

/** Who holds the heart of a country right now, or null when it is neutral. */
export function countryOwner(country: CountryFeature, territories: TerritoryMap): FactionId | null {
  let probe = probes.get(country);
  if (probe === undefined) {
    probe = interiorPoint(country.geometry);
    probes.set(country, probe);
  }
  if (!probe) return null;
  for (const [id, territory] of Object.entries(territories)) {
    if (territory && isInsideArea(probe[0], probe[1], territory)) return id;
  }
  return null;
}
