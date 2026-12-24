import type { Position } from "geojson";
import { wrapPolygon } from "@/lib/antimeridian";
import { combine, repairRegion } from "@/lib/geo/engine";
import {
  EMPTY_REGION,
  type Region,
  type Ring,
  SCALE,
  boundsOf,
  boundsOverlap,
  regionContains,
} from "@/lib/geo/fixed";
import { groupPolygons, toTerritory } from "@/lib/geo/region";
import { readPolygons, sameRegion } from "@/lib/geo/transfer";
import type { FactionId, Territory, TerritoryMap } from "@/types/war";
import { traceContours } from "./contour";
import { grainAt } from "@/lib/conquest/grain";
import type { Grid } from "./grid";
import type { BattleSideInput } from "./types";

/** Land pieces below this many cells are crumbs left between a cell front and a real border. */
const CRUMB_CELLS = 2.5;

/** How far what is taken reaches into land the side already had, in squares. */
const OVERLAP = 4;
/** Longest stretch of a front without a point of its own, in squares. */
const DETAIL = 0.4;

/** Gives an outline the irregularities the front was drawn with while it moved. */
function roughened(
  ring: readonly [number, number][],
  left: number,
  top: number,
): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 1; i < ring.length; i += 1) {
    const [ax, ay] = ring[i - 1]!;
    const [bx, by] = ring[i]!;
    const pieces = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / DETAIL));
    for (let n = 0; n < pieces; n += 1) {
      const x = left + ax + ((bx - ax) * n) / pieces;
      const y = top + ay + ((by - ay) * n) / pieces;
      const [dx, dy] = grainAt(x, y);
      out.push([x - dx, y - dy]);
    }
  }
  out.push(out[0]!);
  return out;
}

function regionOf(polygons: Position[][][]): Region {
  return repairRegion(readPolygons({ type: "MultiPolygon", coordinates: polygons }));
}

/**
 * Turns the owners of cells into exact borders. Only land that changed hands is ever
 * traced from cells, and it is cut out of the real countries, so coastlines and
 * quiet borders stay as they are in the atlas.
 */
export class BorderKeeper {
  private readonly regions: Region[];
  private readonly shapes: Territory[];
  private owner: Uint8Array;
  private readonly islets: { region: Region; host: number; side: number; at: [number, number] }[];

  constructor(
    private readonly grid: Grid,
    private readonly sides: readonly BattleSideInput[],
    owner: Uint8Array,
  ) {
    this.owner = owner;
    this.regions = sides.map((side) =>
      repairRegion(side.countries.flatMap((country) => readPolygons(country.geometry))),
    );
    this.shapes = this.regions.map(toTerritory);
    this.islets = grid.islets
      .filter((islet) => islet.host !== -1)
      .map(({ polygon, host }) => {
        const region = regionOf([polygon]);
        const { minX, minY, maxX, maxY } = boundsOf(region);
        return {
          region,
          host,
          side: owner[host]!,
          at: [(minX + maxX) / 2, (minY + maxY) / 2] as [number, number],
        };
      })
      .filter((islet) => islet.region.length > 0);
  }

  territories(): TerritoryMap {
    const map: Record<FactionId, Territory> = {};
    this.sides.forEach((side, s) => {
      map[side.id] = this.shapes[s]!;
    });
    return map;
  }

  /** Moves the borders to where the cells are now. */
  update(owner: Uint8Array): void {
    const before = this.regions.slice();
    this.sides.forEach((_, side) => {
      const taken = this.takenBy(side, owner);
      if (taken.length > 0) this.give(taken, side);
    });
    for (const islet of this.islets) {
      const side = owner[islet.host]!;
      if (side === islet.side) continue;
      this.give(islet.region, side);
      islet.side = side;
    }
    this.sweepCrumbs(owner);
    this.owner = owner;
    this.regions.forEach((region, s) => {
      if (region !== before[s] && !sameRegion(region, before[s]!)) {
        this.shapes[s] = toTerritory(region);
      }
    });
  }

  /** What a side gains inside an area is exactly what the others lose there. */
  private give(area: Region, side: number): void {
    const bounds = boundsOf(area);
    let gained: Region = EMPTY_REGION;
    this.regions.forEach((region, s) => {
      if (s === side || region.length === 0 || !boundsOverlap(bounds, boundsOf(region))) return;
      const part = combine(region, area, "intersection").region;
      if (part.length === 0) return;
      this.regions[s] = combine(region, area, "difference").region;
      gained = gained.length === 0 ? part : combine(gained, part, "union").region;
    });
    if (gained.length > 0) {
      this.regions[side] = combine(this.regions[side]!, gained, "union").region;
    }
  }

  /**
   * The outline of the cells a side has just taken. It reaches a little into land
   * the side already had and into the sea, where nothing is at stake, so that the
   * smoothed edge never leaves a strip behind.
   */
  private takenBy(side: number, owner: Uint8Array): Region {
    const { grid } = this;
    const { index, column, row, width, height } = grid;
    let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
    const taken: number[] = [];
    for (let c = 0; c < grid.count; c += 1) {
      if (owner[c] !== side || this.owner[c] === side) continue;
      taken.push(c);
      left = Math.min(left, column[c]!);
      right = Math.max(right, column[c]!);
      top = Math.min(top, row[c]!);
      bottom = Math.max(bottom, row[c]!);
    }
    if (taken.length === 0) return EMPTY_REGION;
    const margin = OVERLAP + 3;
    left -= margin;
    top -= margin;
    const w = right + margin + 1 - left;
    const h = bottom + margin + 1 - top;
    const mask = new Uint8Array(w * h);
    for (const c of taken) mask[(row[c]! - top) * w + (column[c]! - left)] = 1;
    for (const c of taken) {
      for (let dy = -OVERLAP; dy <= OVERLAP; dy += 1) {
        for (let dx = -OVERLAP; dx <= OVERLAP; dx += 1) {
          const x = column[c]! + dx;
          const y = row[c]! + dy;
          const i = (y - top) * w + (x - left);
          if (mask[i]) continue;
          const isInside = x >= 0 && y >= 0 && x < width && y < height;
          const other = isInside ? index[y * width + x]! : -1;
          if (other === -1 || owner[other] === side) mask[i] = 1;
        }
      }
    }
    const polygons = traceContours(mask, w, h).map((polygon) =>
      polygon.map((ring) => roughened(ring, left, top).map(([x, y]) => grid.fromSquares(x, y))),
    );
    return regionOf(polygons.flatMap((polygon) => wrapPolygon(polygon)));
  }

  /** Specks without a cell of their own go to whoever holds the ground around them. */
  private sweepCrumbs(owner: Uint8Array): void {
    const { grid } = this;
    const cellWidth = grid.cell * 360 * SCALE;
    this.regions.forEach((region, side) => {
      for (const polygon of groupPolygons(region)) {
        const outer = polygon[0]!;
        const lat = (outer.minY + outer.maxY) / 2 / SCALE;
        const cellArea = cellWidth * cellWidth * Math.cos((lat * Math.PI) / 180);
        if (outer.area2 / 2 > cellArea * CRUMB_CELLS || this.isIslet(outer)) continue;
        const middle: [number, number] = [(outer.minX + outer.maxX) / 2 / SCALE, lat];
        const nearest = grid.nearestCell(middle);
        const holder = nearest === -1 ? side : owner[nearest]!;
        if (holder !== side) this.give(polygon, holder);
      }
    });
  }

  private isIslet(outer: Ring): boolean {
    return this.islets.some(
      ({ at: [x, y] }) =>
        x >= outer.minX &&
        x <= outer.maxX &&
        y >= outer.minY &&
        y <= outer.maxY &&
        regionContains([outer], x, y),
    );
  }
}
