import type { MultiPolygon, Position } from "geojson";
import { feature } from "topojson-client";
import type { GeometryCollection, Topology } from "topojson-specification";
import { COUNTRIES_URL, COUNTRY_STATS_URL } from "@/lib/constants";
import { createCountryLookup } from "@/lib/countries";
import type { CountryCollection, CountryProps } from "@/types/war";
import { mercatorY, polygonsOf } from "./grid";
import { type CountryStats, troopsOf, withParts } from "./roster";
import type { BattleCountry } from "./types";

type CountryTopology = Topology<{ countries: GeometryCollection<CountryProps> }>;

/** Outlines are thinned to this share of a cell: under a pixel in every shot of the war. */
const DETAIL_CELLS = 0.05;
/** Islands below this many cells are left out of a war: they would be specks. */
const SPECK_CELLS = 0.05;
/** The number of cells `Grid` aims for. */
const TARGET_CELLS = 11_000;

/** Country outlines and figures, as the battle worker holds them. */
export class Atlas {
  readonly isLand: (lng: number, lat: number) => boolean;
  /** Arcs in plain degrees, undone from the file's delta encoding. */
  private readonly arcs: Position[][];
  private readonly full: CountryCollection;

  constructor(
    private readonly topology: CountryTopology,
    private readonly stats: CountryStats,
  ) {
    this.arcs = decodeArcs(topology);
    this.full = this.build(this.arcs);
    const lookup = createCountryLookup(this.full);
    this.isLand = (lng, lat) => lookup(lng, lat) !== null;
  }

  static async load(): Promise<Atlas> {
    const read = async (url: string): Promise<unknown> => {
      const response = await fetch(url);
      if (!response.ok) throw new Error("The country data for this battle did not load.");
      return response.json();
    };
    const [topology, stats] = await Promise.all([read(COUNTRIES_URL), read(COUNTRY_STATS_URL)]);
    return new Atlas(topology as CountryTopology, stats as CountryStats);
  }

  private build(arcs: Position[][]): CountryCollection {
    const { transform: _, ...rest } = this.topology;
    const plain = { ...rest, arcs } as CountryTopology;
    return feature(plain, plain.objects.countries) as CountryCollection;
  }

  /**
   * The countries of a war, with the detached parts that belong to them. Outlines are
   * thinned arc by arc, so neighbours go on sharing every point of their border.
   */
  countries(ids: readonly string[]): Map<string, BattleCountry> {
    const wanted = new Set(ids.flatMap(withParts));
    const cell = this.cellSize(wanted);
    const thinned = this.build(this.arcs.map((arc) => thin(arc, (cell * DETAIL_CELLS) ** 2)));
    const areas = new Map(thinned.features.map((f) => [f.properties.id, f]));

    const result = new Map<string, BattleCountry>();
    for (const id of ids) {
      const home = areas.get(id);
      const figures = this.stats[id];
      if (!home || !figures) continue;
      const parts = withParts(id).flatMap((part) => {
        const area = areas.get(part);
        return area ? polygonsOf(area.geometry) : [];
      });
      const solid = parts.filter(([outer]) => outer && outer.length >= 4);
      const large = solid.filter((polygon) => areaOf(polygon[0] ?? []) > cell * cell * SPECK_CELLS);
      const geometry: MultiPolygon = {
        type: "MultiPolygon",
        coordinates: large.length > 0 ? large : solid,
      };
      const [, , seat, lng, lat] = figures;
      result.set(id, {
        id,
        name: home.properties.name,
        iso2: home.properties.iso2,
        geometry,
        troops: withParts(id).reduce((sum, part) => sum + troopsOf(this.stats[part]), 0),
        seat: { name: seat, at: [lng, lat] },
      });
    }
    return result;
  }

  private cellSize(ids: ReadonlySet<string>): number {
    let area = 0;
    for (const { properties, geometry } of this.full.features) {
      if (!ids.has(properties.id)) continue;
      for (const [outer] of polygonsOf(geometry)) area += areaOf(outer ?? []);
    }
    return Math.sqrt(area / TARGET_CELLS);
  }
}

function decodeArcs({ arcs, transform }: CountryTopology): Position[][] {
  if (!transform) return arcs;
  const [kx, ky] = transform.scale;
  const [dx, dy] = transform.translate;
  return arcs.map((arc) => {
    let x = 0;
    let y = 0;
    return arc.map(([stepX = 0, stepY = 0]) => {
      x += stepX;
      y += stepY;
      return [x * kx + dx, y * ky + dy];
    });
  });
}

/** In Mercator units², so that it compares with cells. */
function areaOf(ring: readonly Position[]): number {
  let sum = 0;
  for (let i = 1; i < ring.length; i += 1) {
    const [ax = 0, ay = 0] = ring[i - 1] ?? [];
    const [bx = 0, by = 0] = ring[i] ?? [];
    sum += (bx - ax) * (mercatorY(ay) + mercatorY(by));
  }
  return Math.abs(sum / 720);
}

/** Douglas-Peucker in Mercator units. Closed arcs keep enough points to stay a shape. */
function thin(arc: Position[], tolerance2: number): Position[] {
  if (arc.length <= 4) return arc;
  const points = arc.map(([lng = 0, lat = 0]) => [lng / 360, mercatorY(lat)] as const);
  const keep = new Uint8Array(arc.length);
  const last = arc.length - 1;
  keep[0] = keep[last] = 1;
  const stack: [number, number][] = [];
  const isClosed = points[0]![0] === points[last]![0] && points[0]![1] === points[last]![1];
  if (isClosed) {
    // Split at the point furthest from the start, or the first chord has no length.
    const furthest = points.reduce(
      (best, [x, y], i) => {
        const d = (x - points[0]![0]) ** 2 + (y - points[0]![1]) ** 2;
        return d > best.d ? { d, i } : best;
      },
      { d: -1, i: 0 },
    ).i;
    keep[furthest] = 1;
    stack.push([0, furthest], [furthest, last]);
  } else {
    stack.push([0, last]);
  }
  while (stack.length > 0) {
    const [from, to] = stack.pop()!;
    const [ax, ay] = points[from]!;
    const [bx, by] = points[to]!;
    const length2 = (bx - ax) ** 2 + (by - ay) ** 2;
    let most = tolerance2;
    let split = -1;
    for (let i = from + 1; i < to; i += 1) {
      const [x, y] = points[i]!;
      const t = length2 === 0 ? 0 : Math.min(1, Math.max(0, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / length2));
      const d = (x - ax - t * (bx - ax)) ** 2 + (y - ay - t * (by - ay)) ** 2;
      if (d > most) {
        most = d;
        split = i;
      }
    }
    if (split === -1) continue;
    keep[split] = 1;
    stack.push([from, split], [split, to]);
  }
  const kept = arc.filter((_, i) => keep[i]);
  return isClosed && kept.length < 4 ? arc.filter((_, i) => i % Math.ceil(arc.length / 4) === 0 || i === last) : kept;
}
