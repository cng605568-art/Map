import type { MultiPolygon, Polygon, Position } from "geojson";
import type { LngLat } from "@/types/war";
import type { BattleSideInput } from "./types";

/** Contested land is cut into about this many cells, whatever the size of the war. */
const TARGET_CELLS = 11_000;
/** A war that spans oceans must not need an enormous, mostly empty grid. */
const MAX_GRID = 640_000;
const MAX_LATITUDE = 84;
/** Dry land without its own cells: islets and city states. They fall with a cell nearby. */
export interface Islet {
  polygon: Position[][];
  country: number;
  host: number;
}

/** Web Mercator, 0..1 across the world, with x counted from the emptiest meridian. */
export function mercatorY(lat: number): number {
  const phi = (Math.min(MAX_LATITUDE, Math.max(-MAX_LATITUDE, lat)) * Math.PI) / 180;
  return 0.5 - Math.asinh(Math.tan(phi)) / (2 * Math.PI);
}

export function latitudeOf(y: number): number {
  return (Math.atan(Math.sinh((0.5 - y) * 2 * Math.PI)) * 180) / Math.PI;
}

export function polygonsOf(area: Polygon | MultiPolygon): Position[][][] {
  return area.type === "Polygon" ? [area.coordinates] : area.coordinates;
}

/**
 * Where to cut the round world open: the middle of the widest stretch of meridians
 * without any of the land, or failing that the meridian with the least land on it.
 */
function emptiestMeridian(polygons: Position[][][]): number {
  const land = new Float64Array(720);
  for (const polygon of polygons) {
    let west = Infinity;
    let east = -Infinity;
    for (const [lng = 0] of polygon[0] ?? []) {
      west = Math.min(west, lng);
      east = Math.max(east, lng);
    }
    const from = Math.floor((west + 180) * 2);
    const to = Math.min(from + 719, Math.ceil((east + 180) * 2) - 1);
    const area = mercatorArea(polygon);
    for (let i = from; i <= to; i += 1) land[((i % 720) + 720) % 720]! += area;
  }
  const least = land.reduce((min, value) => Math.min(min, value), Infinity);
  let best = { length: 0, end: 0 };
  let run = 0;
  // Twice round, so that a gap across ±180° counts as one.
  for (let i = 0; i < 1440; i += 1) {
    run = land[i % 720]! <= least ? run + 1 : 0;
    if (run > best.length && run <= 720) best = { length: run, end: i };
  }
  const middle = (best.end + 1 - best.length / 2) / 2 - 180;
  return ((((middle + 180) % 360) + 360) % 360) - 180;
}

/** Planar area in Mercator units, holes subtracted. */
function mercatorArea(polygon: Position[][]): number {
  let area = 0;
  polygon.forEach((ring, index) => {
    let sum = 0;
    for (let i = 1; i < ring.length; i += 1) {
      const [ax = 0, ay = 0] = ring[i - 1] ?? [];
      const [bx = 0, by = 0] = ring[i] ?? [];
      sum += (bx - ax) * (mercatorY(ay) + mercatorY(by));
    }
    area += (index === 0 ? 1 : -1) * Math.abs(sum / 720);
  });
  return Math.max(0, area);
}

/**
 * The battlefield as square cells. Only land of the countries at war has cells;
 * they are numbered densely, so the simulation never looks at the sea.
 */
export class Grid {
  readonly west: number;
  /** Side of a cell in Mercator units. */
  readonly cell: number;
  readonly width: number;
  readonly height: number;
  /** North-west corner, x counted from `west`. */
  readonly x0: number;
  readonly y0: number;
  /** Cell number at a grid square, or -1. */
  readonly index: Int32Array;
  /** Grid square of each cell. */
  readonly column: Int32Array;
  readonly row: Int32Array;
  /** Country of each cell, as an index into `countries`. */
  readonly country: Int16Array;
  /** Eight neighbours per cell, -1 where there is no contested land. Straight ones first. */
  readonly neighbours: Int32Array;
  readonly islets: Islet[];
  readonly count: number;
  /** 1 for cells by the sea. */
  readonly coast: Uint8Array;

  constructor(
    sides: readonly BattleSideInput[],
    isLand: (lng: number, lat: number) => boolean,
  ) {
    const countries = sides.flatMap((side) => side.countries);
    const all = countries.map((country) => polygonsOf(country.geometry));
    this.west = emptiestMeridian(all.flat());

    let area = 0;
    let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const polygon of all.flat()) {
      area += mercatorArea(polygon);
      for (const [lng = 0, lat = 0] of polygon[0] ?? []) {
        const x = this.worldX(lng);
        const y = mercatorY(lat);
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
      }
    }
    const byLand = Math.sqrt(area / TARGET_CELLS);
    const byExtent = Math.sqrt(((maxX - minX) * (maxY - minY)) / MAX_GRID);
    this.cell = Math.max(byLand, byExtent, 1e-7);
    // Two spare squares all round, so that outlines have somewhere to close.
    this.x0 = minX - this.cell * 2;
    this.y0 = minY - this.cell * 2;
    this.width = Math.ceil((maxX - this.x0) / this.cell) + 3;
    this.height = Math.ceil((maxY - this.y0) / this.cell) + 3;

    const owner = new Int16Array(this.width * this.height).fill(-1);
    const bare: { polygon: Position[][]; country: number }[] = [];
    all.forEach((polygons, country) => {
      for (const polygon of polygons) {
        if (this.fill(polygon, country, owner) === 0) bare.push({ polygon, country });
      }
    });
    // Every country gets its seat's square, taken from a neighbour if need be: even
    // Vatican City has to be somewhere.
    countries.forEach((country, i) => {
      const at = this.squareAt(country.seat.at);
      if (at !== -1 && (owner[at] === -1 || !all[i] || !this.hasCells(owner, i))) owner[at] = i;
    });

    let count = 0;
    this.index = new Int32Array(owner.length).fill(-1);
    for (let i = 0; i < owner.length; i += 1) if (owner[i] !== -1) this.index[i] = count++;
    this.count = count;
    this.column = new Int32Array(count);
    this.row = new Int32Array(count);
    this.country = new Int16Array(count);
    this.neighbours = new Int32Array(count * 8).fill(-1);
    const { width } = this;
    const steps = [1, -1, width, -width, width + 1, width - 1, -width + 1, -width - 1];
    for (let i = 0; i < owner.length; i += 1) {
      const c = this.index[i]!;
      if (c === -1) continue;
      this.column[c] = i % width;
      this.row[c] = Math.floor(i / width);
      this.country[c] = owner[i]!;
      steps.forEach((step, n) => {
        this.neighbours[c * 8 + n] = this.index[i + step] ?? -1;
      });
    }
    this.coast = new Uint8Array(count);
    for (let c = 0; c < count; c += 1) {
      for (let n = 0; n < 4 && !this.coast[c]; n += 1) {
        if (this.neighbours[c * 8 + n] !== -1) continue;
        const square = this.row[c]! * width + this.column[c]! + steps[n]!;
        const x = this.x0 + ((square % width) + 0.5) * this.cell;
        const y = this.y0 + (Math.floor(square / width) + 0.5) * this.cell;
        if (!isLand(...this.toMapPoint(x, y))) this.coast[c] = 1;
      }
    }
    this.islets = bare.map(({ polygon, country }) => ({
      polygon,
      country,
      host: this.nearestCell(this.middleOf(polygon), country),
    }));
  }

  private hasCells(owner: Int16Array, country: number): boolean {
    return owner.includes(country);
  }

  worldX(lng: number): number {
    const x = (lng - this.west) / 360;
    return x - Math.floor(x);
  }

  private squareAt([lng, lat]: LngLat): number {
    const column = Math.floor((this.worldX(lng) - this.x0) / this.cell);
    const row = Math.floor((mercatorY(lat) - this.y0) / this.cell);
    if (column < 1 || row < 1 || column >= this.width - 1 || row >= this.height - 1) return -1;
    return row * this.width + column;
  }

  private middleOf([outer = []]: Position[][]): LngLat {
    let lng = 0;
    let lat = 0;
    for (const [x = 0, y = 0] of outer) {
      lng += x;
      lat += y;
    }
    return [lng / Math.max(1, outer.length), lat / Math.max(1, outer.length)];
  }

  /** Claims the squares whose middle lies in the polygon. Returns how many. */
  private fill(polygon: Position[][], country: number, owner: Int16Array): number {
    const rows = new Map<number, number[]>();
    for (const ring of polygon) {
      for (let i = 1; i < ring.length; i += 1) {
        const [aLng = 0, aLat = 0] = ring[i - 1] ?? [];
        const [bLng = 0, bLat = 0] = ring[i] ?? [];
        const ay = (mercatorY(aLat) - this.y0) / this.cell - 0.5;
        const by = (mercatorY(bLat) - this.y0) / this.cell - 0.5;
        if (ay === by) continue;
        const ax = (this.worldX(aLng) - this.x0) / this.cell - 0.5;
        const bx = (this.worldX(bLng) - this.x0) / this.cell - 0.5;
        // An islet right on the cut is in two places at once: let it follow a neighbour.
        if (Math.abs(bx - ax) > 0.5 / this.cell) return 0;
        const from = Math.ceil(Math.min(ay, by));
        const to = Math.ceil(Math.max(ay, by));
        for (let row = from; row < to; row += 1) {
          const x = ax + ((row - ay) / (by - ay)) * (bx - ax);
          const list = rows.get(row);
          if (list) list.push(x);
          else rows.set(row, [x]);
        }
      }
    }
    let filled = 0;
    for (const [row, crossings] of rows) {
      crossings.sort((a, b) => a - b);
      for (let i = 0; i + 1 < crossings.length; i += 2) {
        for (let x = Math.ceil(crossings[i]!); x <= crossings[i + 1]!; x += 1) {
          owner[row * this.width + x] = country;
          filled += 1;
        }
      }
    }
    return filled;
  }

  /** Middle of a cell in Mercator units. */
  centreX(cell: number): number {
    return this.x0 + (this.column[cell]! + 0.5) * this.cell;
  }

  centreY(cell: number): number {
    return this.y0 + (this.row[cell]! + 0.5) * this.cell;
  }

  /** The cell at a point in Mercator units, or -1. */
  cellAt(x: number, y: number): number {
    const column = Math.floor((x - this.x0) / this.cell);
    const row = Math.floor((y - this.y0) / this.cell);
    if (column < 0 || row < 0 || column >= this.width || row >= this.height) return -1;
    return this.index[row * this.width + column]!;
  }

  /** From Mercator units to degrees. Longitudes may run past 180: see `west`. */
  toLngLat(x: number, y: number): LngLat {
    return [this.west + x * 360, latitudeOf(y)];
  }

  /** The same, brought into -180..180. */
  toMapPoint(x: number, y: number): LngLat {
    const [lng, lat] = this.toLngLat(x, y);
    return [((((lng + 180) % 360) + 360) % 360) - 180, lat];
  }

  /** From degrees to squares, counted from the north-west corner. */
  toSquares([lng, lat]: LngLat): [column: number, row: number] {
    return [
      (this.worldX(lng) - this.x0) / this.cell,
      (mercatorY(lat) - this.y0) / this.cell,
    ];
  }

  /** From a corner of the grid, counted in squares, to degrees. */
  fromSquares(column: number, row: number): LngLat {
    return this.toLngLat(this.x0 + column * this.cell, this.y0 + row * this.cell);
  }

  /** The closest cell, of one country only when asked. -1 when there is none. */
  nearestCell(point: LngLat, country = -1): number {
    const column = (this.worldX(point[0]) - this.x0) / this.cell - 0.5;
    const row = (mercatorY(point[1]) - this.y0) / this.cell - 0.5;
    let best = -1;
    let least = Infinity;
    for (let c = 0; c < this.count; c += 1) {
      if (country !== -1 && this.country[c] !== country) continue;
      const distance = (this.column[c]! - column) ** 2 + (this.row[c]! - row) ** 2;
      if (distance < least) {
        least = distance;
        best = c;
      }
    }
    return best;
  }
}
