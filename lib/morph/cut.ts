import type { Position } from "geojson";
import { traceFront, type Field } from "./field";
import { NEUTRAL, type Overlay } from "./overlay";
import { faceLeftOf, type Region, type Regions } from "./regions";

/** Where a front line meets an existing border. `along` runs 0..1 from the edge's a to b. */
export interface Cut {
  along: number;
  /** Index into RegionCut.points. */
  point: number;
}

/** One region at one moment. "Held" is the side of the front that belongs to its anchor. */
export interface RegionCut {
  points: Position[];
  /** Whether each of region.edges starts (at its a end) on the held side. */
  heldAtStart: Uint8Array;
  /** Sorted cuts, by index into region.edges. */
  cuts: Map<number, Cut[]>;
  /** Stretches of front inside the region, held side on the left. Closed when first === last. */
  fronts: { path: number[]; cycle: number }[];
}

/** Everything about a region that does not depend on the moment. */
export class RegionCutter {
  private readonly ax: Float64Array;
  private readonly ay: Float64Array;
  private readonly bx: Float64Array;
  private readonly by: Float64Array;
  /** Region-local vertex ids of each edge's ends. */
  private readonly vertexA: Int32Array;
  private readonly vertexB: Int32Array;
  /** One vertex per connected piece of border, then the edges in an order that spreads from it. */
  private readonly roots: number[] = [];
  private readonly order: Int32Array;
  private readonly vertices: Position[] = [];
  private readonly buckets: Int32Array[];
  private readonly columns: number;
  private readonly rows: number;
  private readonly minX: number;
  private readonly minY: number;
  private readonly cellX: number;
  private readonly cellY: number;
  private readonly tested: Int32Array;
  private testId = 0;

  constructor(
    private readonly overlay: Overlay,
    private readonly regions: Regions,
    private readonly index: number,
    private readonly field: Field,
  ) {
    const region = regions.list[index]!;
    const count = region.edges.length;
    this.ax = new Float64Array(count);
    this.ay = new Float64Array(count);
    this.bx = new Float64Array(count);
    this.by = new Float64Array(count);
    this.vertexA = new Int32Array(count);
    this.vertexB = new Int32Array(count);
    this.tested = new Int32Array(count);
    const local = new Map<number, number>();
    const localId = (v: number) => {
      let id = local.get(v);
      if (id === undefined) {
        id = this.vertices.length;
        local.set(v, id);
        this.vertices.push(overlay.positions[v]!);
      }
      return id;
    };
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    region.edges.forEach((e, i) => {
      const a = overlay.positions[overlay.edgeA[e]!]!;
      const b = overlay.positions[overlay.edgeB[e]!]!;
      this.ax[i] = a[0]!;
      this.ay[i] = a[1]!;
      this.bx[i] = b[0]!;
      this.by[i] = b[1]!;
      minX = Math.min(minX, a[0]!, b[0]!);
      maxX = Math.max(maxX, a[0]!, b[0]!);
      minY = Math.min(minY, a[1]!, b[1]!);
      maxY = Math.max(maxY, a[1]!, b[1]!);
      this.vertexA[i] = localId(overlay.edgeA[e]!);
      this.vertexB[i] = localId(overlay.edgeB[e]!);
    });
    this.order = this.spanningOrder();

    this.columns = this.rows = Math.min(96, Math.max(4, Math.ceil(Math.sqrt(count))));
    this.minX = minX;
    this.minY = minY;
    this.cellX = Math.max((maxX - minX) / this.columns, 1e-9);
    this.cellY = Math.max((maxY - minY) / this.rows, 1e-9);
    const lists: number[][] = Array.from({ length: this.columns * this.rows }, () => []);
    for (let i = 0; i < count; i++) {
      this.eachBucket(this.ax[i]!, this.ay[i]!, this.bx[i]!, this.by[i]!, (c) => lists[c]!.push(i));
    }
    this.buckets = lists.map((list) => Int32Array.from(list));
  }

  /** Breadth-first edge order; every later edge has a vertex whose side is already known. */
  private spanningOrder(): Int32Array {
    const count = this.ax.length;
    const incident: number[][] = this.vertices.map(() => []);
    for (let i = 0; i < count; i++) {
      incident[this.vertexA[i]!]!.push(i);
      incident[this.vertexB[i]!]!.push(i);
    }
    const order: number[] = [];
    const seenVertex = new Uint8Array(this.vertices.length);
    const seenEdge = new Uint8Array(count);
    for (let v = 0; v < this.vertices.length; v++) {
      if (seenVertex[v]) continue;
      this.roots.push(v);
      seenVertex[v] = 1;
      const queue = [v];
      for (let q = 0; q < queue.length; q++) {
        for (const e of incident[queue[q]!]!) {
          if (seenEdge[e]) continue;
          seenEdge[e] = 1;
          order.push(e);
          const other = this.vertexA[e] === queue[q] ? this.vertexB[e]! : this.vertexA[e]!;
          if (seenVertex[other]) continue;
          seenVertex[other] = 1;
          queue.push(other);
        }
      }
    }
    return Int32Array.from(order);
  }

  private eachBucket(
    ax: number,
    ay: number,
    bx: number,
    by: number,
    visit: (cell: number) => void,
  ): void {
    const col0 = Math.floor((Math.min(ax, bx) - this.minX) / this.cellX - 1e-6);
    const col1 = Math.floor((Math.max(ax, bx) - this.minX) / this.cellX + 1e-6);
    const row0 = Math.floor((Math.min(ay, by) - this.minY) / this.cellY - 1e-6);
    const row1 = Math.floor((Math.max(ay, by) - this.minY) / this.cellY + 1e-6);
    for (let row = Math.max(0, row0); row <= Math.min(this.rows - 1, row1); row++) {
      for (let col = Math.max(0, col0); col <= Math.min(this.columns - 1, col1); col++) {
        visit(row * this.columns + col);
      }
    }
  }

  /** Splits the region along the front at `level`. Throws when the geometry is inconsistent. */
  cut(level: number): RegionCut {
    const { overlay, regions, index } = this;
    const loops = traceFront(this.field, level);
    const points: Position[] = [];
    const cuts = new Map<number, Cut[]>();
    const fronts: RegionCut["fronts"] = [];
    const regionOf = (halfEdge: number) => regions.ofCycle[overlay.cycle[halfEdge]!]!;

    for (const loop of loops) {
      const hits = this.crossings(loop);
      const size = loop.length / 2;
      if (hits.length === 0) {
        const facing = faceLeftOf(overlay, loop[0]!, loop[1]!, regions.list[index]!.edges);
        if (facing < 0 || regionOf(facing) !== index) continue;
        const path: number[] = [];
        for (let i = 0; i < size; i++) {
          path.push(points.length);
          points.push([loop[2 * i]!, loop[2 * i + 1]!]);
        }
        path.push(path[0]!);
        fronts.push({ path, cycle: overlay.cycle[facing]! });
        continue;
      }
      const nodes = hits.map((hit) => {
        const { edge, along } = hit;
        const point = points.length;
        points.push([
          this.ax[edge]! + (this.bx[edge]! - this.ax[edge]!) * along,
          this.ay[edge]! + (this.by[edge]! - this.ay[edge]!) * along,
        ]);
        const list = cuts.get(edge);
        if (list) list.push({ along, point });
        else cuts.set(edge, [{ along, point }]);
        return point;
      });
      for (let k = 0; k < hits.length; k++) {
        const here = hits[k]!;
        const there = hits[(k + 1) % hits.length]!;
        const e = regions.list[index]!.edges[here.edge]!;
        const entered = here.intoLeft ? 2 * e : 2 * e + 1;
        if (regionOf(entered) !== index) continue;
        const path = [nodes[k]!];
        // Loop vertices strictly between the two crossings, wrapping past the loop's end.
        let i = here.segment;
        let left =
          k + 1 < hits.length
            ? there.segment - here.segment
            : there.segment + size - here.segment;
        while (left-- > 0) {
          i = (i + 1) % size;
          path.push(points.length);
          points.push([loop[2 * i]!, loop[2 * i + 1]!]);
        }
        path.push(nodes[(k + 1) % hits.length]!);
        fronts.push({ path, cycle: overlay.cycle[entered]! });
      }
    }
    for (const list of cuts.values()) list.sort((p, q) => p.along - q.along);
    return { points, cuts, fronts, heldAtStart: this.sides(loops, cuts) };
  }

  private crossings(
    loop: Float64Array,
  ): { segment: number; edge: number; along: number; intoLeft: boolean }[] {
    const size = loop.length / 2;
    const hits: { segment: number; t: number; edge: number; along: number; intoLeft: boolean }[] = [];
    for (let i = 0; i < size; i++) {
      const j = i + 1 === size ? 0 : i + 1;
      const px = loop[2 * i]!;
      const py = loop[2 * i + 1]!;
      const qx = loop[2 * j]!;
      const qy = loop[2 * j + 1]!;
      const id = ++this.testId;
      this.eachBucket(px, py, qx, qy, (cell) => {
        for (const e of this.buckets[cell]!) {
          if (this.tested[e] === id) continue;
          this.tested[e] = id;
          const ax = this.ax[e]!;
          const ay = this.ay[e]!;
          const bx = this.bx[e]!;
          const by = this.by[e]!;
          const sideP = (bx - ax) * (py - ay) - (by - ay) * (px - ax);
          const sideQ = (bx - ax) * (qy - ay) - (by - ay) * (qx - ax);
          if (sideP > 0 === sideQ > 0) continue;
          const sideA = (qx - px) * (ay - py) - (qy - py) * (ax - px);
          const sideB = (qx - px) * (by - py) - (qy - py) * (bx - px);
          if (sideA > 0 === sideB > 0) continue;
          hits.push({
            segment: i,
            t: sideP / (sideP - sideQ),
            edge: e,
            along: sideA / (sideA - sideB),
            intoLeft: sideQ > 0,
          });
        }
      });
    }
    return hits.sort((p, q) => p.segment - q.segment || p.t - q.t);
  }

  /** Side of every edge start, carried along borders and flipped at each cut. */
  private sides(loops: Float64Array[], cuts: Map<number, Cut[]>): Uint8Array {
    const side = new Int8Array(this.vertices.length).fill(-1);
    for (const v of this.roots) {
      const p = this.vertices[v]!;
      side[v] = windsAround(loops, p[0]!, p[1]!) ? 1 : 0;
    }
    for (const e of this.order) {
      const a = this.vertexA[e]!;
      const b = this.vertexB[e]!;
      const flips = (cuts.get(e)?.length ?? 0) % 2;
      if (side[a] === -1) side[a] = side[b]! ^ flips;
      else if (side[b] === -1) side[b] = side[a]! ^ flips;
      else if ((side[a]! ^ flips) !== side[b]) throw new Error("front crosses a border unevenly");
    }
    const held = new Uint8Array(this.ax.length);
    for (let e = 0; e < held.length; e++) held[e] = side[this.vertexA[e]!]!;
    return held;
  }
}

function windsAround(loops: Float64Array[], x: number, y: number): boolean {
  let inside = false;
  for (const loop of loops) {
    for (let i = 0, j = loop.length - 2; i < loop.length; j = i, i += 2) {
      const py = loop[i + 1]!;
      const qy = loop[j + 1]!;
      if (py > y === qy > y) continue;
      const px = loop[i]!;
      if (x < ((loop[j]! - px) * (y - py)) / (qy - py) + px) inside = !inside;
    }
  }
  return inside;
}

/** Owner of a face that changes hands, on either side of its front. */
export function ownerBehind(
  overlay: Overlay,
  region: Region,
  cycle: number,
  held: boolean,
): number {
  const before = overlay.cycleFrom[cycle] ?? NEUTRAL;
  const after = overlay.cycleTo[cycle] ?? NEUTRAL;
  return held !== region.retreat ? after : before;
}
