import {
  type Bounds,
  type Region,
  type Ring,
  EMPTY_REGION,
  boundsOf,
  boundsOverlap,
  cross,
  edgeAreaKm2,
  isSliver,
  makeRing,
  regionContains,
  regionAreaKm2,
  reverseRing,
  ringAreaKm2,
  sinLat,
} from "./fixed";

/**
 * Exact polygon overlay by snap rounding.
 *
 * Turf's sweep-line rebuilds both polygons completely, so a dab of paint on Russia costs as
 * much as re-cutting Russia. Here only the edges that share a bounding box with the brush are
 * examined; every other vertex is copied through untouched. That makes a stroke cost what the
 * brush touches, and since nothing is ever cut into tiles there are no seams to hide.
 *
 *  1. Find where the two boundaries cross and round those points to the integer grid.
 *  2. Split every nearby edge at each vertex whose 1-unit pixel it passes through (Hobby's
 *     snap rounding). Afterwards edges meet only at shared vertices, or coincide exactly.
 *  3. Cut both boundaries into runs at shared vertices. A run lies wholly inside or wholly
 *     outside the other region, and the turn order at its first vertex says which.
 *  4. Keep the runs the operation needs and link them back into rings.
 */
export type OverlayOp = "union" | "difference" | "intersection";

export interface OverlayResult {
  /** The very same reference as the subject when the operation changed nothing. */
  region: Region;
  /** Signed change in the subject's area, km². */
  deltaKm2: number;
}

/** The result could not be linked into closed rings. Callers fall back to Turf. */
export class TopologyError extends Error {
  override name = "TopologyError";
}

/* Vertex flags */
const ON_A = 1;
const ON_B = 2;
const SHARED = ON_A | ON_B;
/** Lies on an edge that was split, so rounding may have folded a boundary onto itself here. */
const RECUT = 4;
/** End of an edge whose own twin runs back along it. */
const FOLD = 8;

const INSIDE = 1;
const OUTSIDE = 0;
const SAME = 2;
const OPPOSITE = 3;
type Status = typeof INSIDE | typeof OUTSIDE | typeof SAME | typeof OPPOSITE;

/** Rings of one operand with every split applied. Vertex k starts edge k. */
interface Expanded {
  bit: typeof ON_A | typeof ON_B;
  rings: Ring[];
  /** First vertex of each ring; one extra entry closes the last. */
  start: number[];
  split: boolean[];
  xy: Int32Array;
  /** Arrangement vertex id, or -1 for vertices no local edge touches. */
  id: Int32Array;
  /** 1 when edge k lies outside the shared window, hence outside the other operand. */
  far: Uint8Array;
}

/** A directed piece of result boundary running between two shared vertices. */
interface Chain {
  side: Expanded;
  ring: number;
  from: number;
  count: number;
  reversed: boolean;
  startId: number;
  endId: number;
  used: boolean;
}

function grow(source: Int32Array, size: number): Int32Array<ArrayBuffer> {
  const next = new Int32Array(Math.max(size, source.length * 2));
  next.set(source);
  return next;
}

/**
 * One instance is reused for every operation: at 60 ticks a second, allocating these buffers
 * afresh would cost more in garbage collection than the geometry itself.
 */
class Arrangement {
  /* Shared window and its grid */
  private window: Bounds = { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  private cols = 1;
  private rows = 1;
  private cellW = 1;
  private cellH = 1;
  private cellEdges = new Int32Array(0);
  private cellPoints = new Int32Array(0);
  private visited = new Int32Array(256);
  private visitedCount = 0;

  /* Edges registered in cells, as linked lists */
  private linkNext = new Int32Array(1024);
  private linkEdge = new Int32Array(1024);
  private linkCount = 0;

  /* Local edges of both operands, A first */
  private ex0 = new Int32Array(1024);
  private ey0 = new Int32Array(1024);
  private ex1 = new Int32Array(1024);
  private ey1 = new Int32Array(1024);
  private eStart = new Int32Array(1024);
  private eEnd = new Int32Array(1024);
  private eSplit = new Int32Array(1024);
  private eStamp = new Int32Array(1024);
  private edgeCount = 0;

  /* Interned vertices */
  private px = new Int32Array(1024);
  private py = new Int32Array(1024);
  private pNext = new Int32Array(1024);
  private pFlags = new Int32Array(1024);
  private pStar = new Int32Array(1024);
  private pSeen = new Int32Array(1024);
  private pointCount = 0;
  private table = new Int32Array(4096);
  private tableMask = 4095;

  /* Splits per edge, as linked lists */
  private splitNext = new Int32Array(1024);
  private splitPoint = new Int32Array(1024);
  private splitCount = 0;
  /** Bookkeeping for area that changes by re-cutting edges rather than by moving land. */
  private areaShiftKm2 = 0;

  /* Star entries: directed edges leaving or entering a shared vertex */
  private starNext: number[] = [];
  private starTo: number[] = [];
  private starSign: number[] = [];
  private starBit: number[] = [];

  /* Net direction of the boundary edges joining two vertices, per operand */
  private pairIndex = new Map<number, number>();
  private pairA: number[] = [];
  private pairB: number[] = [];
  private pairEnds: number[] = [];

  /* Ring under construction */
  private outXY = new Int32Array(4096);
  private outId = new Int32Array(2048);
  private outCount = 0;
  private ringSerial = 0;

  run(subject: Region, clip: Region, op: OverlayOp): OverlayResult {
    const clipBounds = boundsOf(clip);
    const out: Ring[] = [];
    const near: Ring[] = [];
    for (const ring of subject) {
      if (boundsOverlap(ring, clipBounds)) near.push(ring);
      else if (op !== "intersection") out.push(ring);
    }
    if (near.length === 0) {
      if (op === "union" && clip.length > 0) {
        return { region: [...subject, ...clip], deltaKm2: regionAreaKm2(clip) };
      }
      if (op === "intersection") return { region: EMPTY_REGION, deltaKm2: 0 };
      return { region: subject, deltaKm2: 0 };
    }

    const nearBounds = boundsOf(near);
    this.window = {
      minX: Math.max(clipBounds.minX, nearBounds.minX) - 1,
      minY: Math.max(clipBounds.minY, nearBounds.minY) - 1,
      maxX: Math.min(clipBounds.maxX, nearBounds.maxX) + 1,
      maxY: Math.min(clipBounds.maxY, nearBounds.maxY) + 1,
    };

    this.edgeCount = 0;
    const localA = this.gather(near);
    const firstB = this.edgeCount;
    const localB = this.gather(clip);

    this.openGrid();
    this.internEndpoints();
    this.findCrossings(firstB);
    this.snapToPixels();

    const a = this.expand(near, localA, ON_A, 0);
    const chains: Chain[] = [];
    // Area under an edge is not linear in its length, so splitting one shifts the total a little.
    let delta = op === "intersection" ? 0 : this.areaShiftKm2;
    const b = this.expand(clip, localB, ON_B, firstB);
    this.connect(a, b);

    let changed = false;

    near.forEach((ring, i) => {
      if (localA[i]! > 0) return;
      if (op !== "intersection") out.push(ring);
    });
    clip.forEach((ring, i) => {
      if (localB[i]! > 0 || op !== "union") return;
      out.push(ring);
      delta += ringAreaKm2(ring);
      changed = true;
    });

    this.classify(a, b, clip, (ring, from, count, status, startId, endId) => {
      const keep =
        op === "union"
          ? status === OUTSIDE || status === SAME
          : op === "difference"
            ? status === OUTSIDE || status === OPPOSITE
            : status === INSIDE || status === SAME;
      if (!keep) {
        changed = true;
        if (op !== "intersection") delta -= this.runArea(a, ring, from, count);
      } else if (startId === -1) {
        this.emitWhole(a, ring, false, out);
      } else {
        chains.push({ side: a, ring, from, count, reversed: false, startId, endId, used: false });
      }
    });

    this.classify(b, a, near, (ring, from, count, status, startId, endId) => {
      const wanted = op === "union" ? OUTSIDE : INSIDE;
      if (status !== wanted) return;
      changed = true;
      const reversed = op === "difference";
      if (op !== "intersection") {
        delta += (reversed ? -1 : 1) * this.runArea(b, ring, from, count);
      }
      if (startId === -1) {
        this.emitWhole(b, ring, reversed, out);
      } else {
        chains.push({
          side: b,
          ring,
          from,
          count,
          reversed,
          startId: reversed ? endId : startId,
          endId: reversed ? startId : endId,
          used: false,
        });
      }
    });

    if (!changed && op !== "intersection") return { region: subject, deltaKm2: 0 };
    this.areaShiftKm2 = 0;
    this.link(chains, out);
    return { region: out, deltaKm2: delta + this.areaShiftKm2 };
  }

  /* ---------------------------------------------------------------- */
  /* Step 1: local edges, crossings                                    */
  /* ---------------------------------------------------------------- */

  /** Collects edges overlapping the window. Returns how many each ring contributed. */
  private gather(rings: readonly Ring[]): number[] {
    const counts: number[] = [];
    for (const ring of rings) {
      const before = this.edgeCount;
      if (boundsOverlap(ring, this.window)) {
        const { c } = ring;
        const n = c.length;
        let ax = c[0]!;
        let ay = c[1]!;
        for (let i = 2; i <= n; i += 2) {
          const j = i === n ? 0 : i;
          const bx = c[j]!;
          const by = c[j + 1]!;
          if (this.overlapsWindow(ax, ay, bx, by)) {
            const e = this.edgeCount;
            if (e === this.ex0.length) this.growEdges();
            this.ex0[e] = ax;
            this.ey0[e] = ay;
            this.ex1[e] = bx;
            this.ey1[e] = by;
            this.edgeCount = e + 1;
          }
          ax = bx;
          ay = by;
        }
      }
      counts.push(this.edgeCount - before);
    }
    return counts;
  }

  private growEdges(): void {
    const size = this.ex0.length * 2;
    this.ex0 = grow(this.ex0, size);
    this.ey0 = grow(this.ey0, size);
    this.ex1 = grow(this.ex1, size);
    this.ey1 = grow(this.ey1, size);
    this.eStart = new Int32Array(size);
    this.eEnd = new Int32Array(size);
    this.eSplit = new Int32Array(size);
    this.eStamp = new Int32Array(size);
  }

  private openGrid(): void {
    const { window: w, edgeCount } = this;
    const width = w.maxX - w.minX + 1;
    const height = w.maxY - w.minY + 1;
    const cells = Math.min(16384, Math.max(1, edgeCount));
    const aspect = width / height;
    this.cols = Math.min(256, Math.max(1, Math.round(Math.sqrt(cells * aspect))));
    this.rows = Math.min(256, Math.max(1, Math.round(cells / this.cols)));
    this.cellW = width / this.cols;
    this.cellH = height / this.rows;
    const total = this.cols * this.rows;
    if (this.cellEdges.length < total) {
      this.cellEdges = new Int32Array(total);
      this.cellPoints = new Int32Array(total);
    }
    this.cellEdges.fill(-1, 0, total);
    this.cellPoints.fill(-1, 0, total);
    this.linkCount = 0;
    this.pointCount = 0;
    this.splitCount = 0;
    this.eSplit.fill(-1, 0, edgeCount);
    this.eStamp.fill(-1, 0, edgeCount);
    let size = this.table.length;
    while (size < edgeCount * 6) size *= 2;
    if (size !== this.table.length) this.table = new Int32Array(size);
    this.tableMask = size - 1;
    this.table.fill(-1);
  }

  private col(x: number): number {
    const c = Math.floor((x - this.window.minX) / this.cellW);
    return c < 0 ? 0 : c >= this.cols ? this.cols - 1 : c;
  }

  private row(y: number): number {
    const r = Math.floor((y - this.window.minY) / this.cellH);
    return r < 0 ? 0 : r >= this.rows ? this.rows - 1 : r;
  }

  /** Lists the cells a segment passes within two units of, into `visited`. */
  private visit(x0: number, y0: number, x1: number, y1: number): void {
    const w = this.window;
    const loX = Math.max(Math.min(x0, x1) - 2, w.minX);
    const hiX = Math.min(Math.max(x0, x1) + 2, w.maxX);
    const loY = Math.max(Math.min(y0, y1) - 2, w.minY);
    const hiY = Math.min(Math.max(y0, y1) + 2, w.maxY);
    this.visitedCount = 0;
    if (loX > hiX || loY > hiY) return;
    const r0 = this.row(loY);
    const r1 = this.row(hiY);
    const slope = y1 === y0 ? 0 : (x1 - x0) / (y1 - y0);
    for (let r = r0; r <= r1; r += 1) {
      let left = loX;
      let right = hiX;
      if (r1 > r0 && y1 !== y0) {
        // Only the stretch of the segment inside this row, padded for rounding.
        const bottom = w.minY + r * this.cellH - 2;
        const top = bottom + this.cellH + 4;
        const xa = x0 + (Math.min(Math.max(bottom, loY), hiY) - y0) * slope;
        const xb = x0 + (Math.min(Math.max(top, loY), hiY) - y0) * slope;
        const pad = 3 + 2 * Math.abs(slope);
        left = Math.max(left, Math.min(xa, xb) - pad);
        right = Math.min(right, Math.max(xa, xb) + pad);
        if (left > right) continue;
      }
      const c1 = this.col(right);
      for (let c = this.col(left); c <= c1; c += 1) {
        if (this.visitedCount === this.visited.length) {
          this.visited = grow(this.visited, this.visitedCount + 1);
        }
        this.visited[this.visitedCount] = r * this.cols + c;
        this.visitedCount += 1;
      }
    }
  }

  /** Returns the id of a vertex, adding it to the arrangement when it is new. */
  private intern(x: number, y: number): number {
    let h = Math.imul(x, 0x9e3779b1) ^ Math.imul(y, 0x85ebca6b);
    h = (h ^ (h >>> 15)) & this.tableMask;
    for (let found = this.table[h]!; found !== -1; found = this.table[h]!) {
      if (this.px[found] === x && this.py[found] === y) return found;
      h = (h + 1) & this.tableMask;
    }
    const id = this.pointCount;
    if (id === this.px.length) this.growPoints();
    this.pointCount = id + 1;
    this.table[h] = id;
    this.px[id] = x;
    this.py[id] = y;
    this.pFlags[id] = 0;
    this.pStar[id] = -1;
    this.pSeen[id] = 0;
    this.pNext[id] = -1;
    const w = this.window;
    if (x >= w.minX && x <= w.maxX && y >= w.minY && y <= w.maxY) {
      const cell = this.row(y) * this.cols + this.col(x);
      this.pNext[id] = this.cellPoints[cell]!;
      this.cellPoints[cell] = id;
    }
    if (this.pointCount * 2 > this.table.length) this.rehash();
    return id;
  }

  private growPoints(): void {
    const size = this.px.length * 2;
    this.px = grow(this.px, size);
    this.py = grow(this.py, size);
    this.pNext = grow(this.pNext, size);
    this.pFlags = grow(this.pFlags, size);
    this.pStar = grow(this.pStar, size);
    this.pSeen = grow(this.pSeen, size);
  }

  private rehash(): void {
    this.table = new Int32Array(this.table.length * 2).fill(-1);
    this.tableMask = this.table.length - 1;
    for (let id = 0; id < this.pointCount; id += 1) {
      let h = Math.imul(this.px[id]!, 0x9e3779b1) ^ Math.imul(this.py[id]!, 0x85ebca6b);
      h = (h ^ (h >>> 15)) & this.tableMask;
      while (this.table[h] !== -1) h = (h + 1) & this.tableMask;
      this.table[h] = id;
    }
  }

  private internEndpoints(): void {
    for (let e = 0; e < this.edgeCount; e += 1) {
      this.eStart[e] = this.intern(this.ex0[e]!, this.ey0[e]!);
      this.eEnd[e] = this.intern(this.ex1[e]!, this.ey1[e]!);
    }
  }

  private addSplit(edge: number, point: number): void {
    if (this.splitCount === this.splitNext.length) {
      this.splitNext = grow(this.splitNext, this.splitCount + 1);
      this.splitPoint = grow(this.splitPoint, this.splitCount + 1);
    }
    this.splitPoint[this.splitCount] = point;
    this.splitNext[this.splitCount] = this.eSplit[edge]!;
    this.eSplit[edge] = this.splitCount;
    this.splitCount += 1;
  }

  /** Proper crossings only: touching and overlapping edges are settled by pixel snapping. */
  private findCrossings(firstB: number): void {
    for (let e = firstB; e < this.edgeCount; e += 1) {
      this.visit(this.ex0[e]!, this.ey0[e]!, this.ex1[e]!, this.ey1[e]!);
      for (let v = 0; v < this.visitedCount; v += 1) {
        const cell = this.visited[v]!;
        if (this.linkCount === this.linkNext.length) {
          this.linkNext = grow(this.linkNext, this.linkCount + 1);
          this.linkEdge = grow(this.linkEdge, this.linkCount + 1);
        }
        this.linkEdge[this.linkCount] = e;
        this.linkNext[this.linkCount] = this.cellEdges[cell]!;
        this.cellEdges[cell] = this.linkCount;
        this.linkCount += 1;
      }
    }
    for (let a = 0; a < firstB; a += 1) {
      const ax0 = this.ex0[a]!;
      const ay0 = this.ey0[a]!;
      const ax1 = this.ex1[a]!;
      const ay1 = this.ey1[a]!;
      this.visit(ax0, ay0, ax1, ay1);
      for (let v = 0; v < this.visitedCount; v += 1) {
        let link = this.cellEdges[this.visited[v]!]!;
        while (link !== -1) {
          const b = this.linkEdge[link]!;
          link = this.linkNext[link]!;
          if (this.eStamp[b] === a) continue;
          this.eStamp[b] = a;
          const bx0 = this.ex0[b]!;
          const by0 = this.ey0[b]!;
          const bx1 = this.ex1[b]!;
          const by1 = this.ey1[b]!;
          const a0 = cross(bx1 - bx0, by1 - by0, ax0 - bx0, ay0 - by0);
          const a1 = cross(bx1 - bx0, by1 - by0, ax1 - bx0, ay1 - by0);
          if (!((a0 > 0 && a1 < 0) || (a0 < 0 && a1 > 0))) continue;
          const b0 = cross(ax1 - ax0, ay1 - ay0, bx0 - ax0, by0 - ay0);
          const b1 = cross(ax1 - ax0, ay1 - ay0, bx1 - ax0, by1 - ay0);
          if (!((b0 > 0 && b1 < 0) || (b0 < 0 && b1 > 0))) continue;
          // Measured from the lower endpoint, so that both neighbours of a shared border,
          // which run along it in opposite directions, round to the same point.
          const forward = ax0 < ax1 || (ax0 === ax1 && ay0 < ay1);
          const t = forward ? a0 / (a0 - a1) : a1 / (a1 - a0);
          const x = forward ? ax0 + t * (ax1 - ax0) : ax1 + t * (ax0 - ax1);
          const y = forward ? ay0 + t * (ay1 - ay0) : ay1 + t * (ay0 - ay1);
          const id = this.intern(Math.round(x), Math.round(y));
          this.addSplit(a, id);
          this.addSplit(b, id);
        }
      }
    }
  }

  /* ---------------------------------------------------------------- */
  /* Step 2: snap rounding                                             */
  /* ---------------------------------------------------------------- */

  private snapToPixels(): void {
    for (let e = 0; e < this.edgeCount; e += 1) {
      this.visit(this.ex0[e]!, this.ey0[e]!, this.ex1[e]!, this.ey1[e]!);
      for (let v = 0; v < this.visitedCount; v += 1) {
        for (let p = this.cellPoints[this.visited[v]!]!; p !== -1; p = this.pNext[p]!) {
          if (this.passesThrough(e, p)) this.addSplit(e, p);
        }
      }
    }
    this.snapOutsideWindow();
  }

  /**
   * Rounding tilts a split edge along its whole length, including the part beyond the window
   * that the grid does not cover. Few edges straddle the window, so these are compared directly.
   */
  private snapOutsideWindow(): void {
    const { minX, minY, maxX, maxY } = this.window;
    const outside: number[] = [];
    for (let p = 0; p < this.pointCount; p += 1) {
      const x = this.px[p]!;
      const y = this.py[p]!;
      if (x < minX || x > maxX || y < minY || y > maxY) outside.push(p);
    }
    if (outside.length === 0) return;
    for (let e = 0; e < this.edgeCount; e += 1) {
      if (this.eSplit[e] === -1) continue;
      for (const p of outside) {
        if (this.passesThrough(e, p)) this.addSplit(e, p);
      }
    }
  }

  /** Whether an edge crosses the unit pixel of a vertex other than its own endpoints. */
  private passesThrough(e: number, p: number): boolean {
    if (p === this.eStart[e] || p === this.eEnd[e]) return false;
    const x = this.px[p]!;
    const y = this.py[p]!;
    const x0 = this.ex0[e]!;
    const x1 = this.ex1[e]!;
    if (x0 < x1 ? x < x0 || x > x1 : x < x1 || x > x0) return false;
    const y0 = this.ey0[e]!;
    const y1 = this.ey1[e]!;
    if (y0 < y1 ? y < y0 || y > y1 : y < y1 || y > y0) return false;
    const dx = x1 - x0;
    const dy = y1 - y0;
    const off = cross(dx, dy, x - x0, y - y0);
    const reach = (Math.abs(dx) + Math.abs(dy)) / 2;
    if (off < reach && off > -reach) return true;
    if (off > reach || off < -reach) return false;
    // Exactly through a corner. Pixels are half-open like Math.round, owning only the lower
    // left one; otherwise an edge could be pulled to two neighbouring pixels and cross itself.
    return dx > 0 ? dy < 0 && off > 0 : dy > 0 && off < 0;
  }

  /** Rewrites rings with their splits in place, copying distant vertices straight through. */
  private expand(
    rings: readonly Ring[],
    localCounts: readonly number[],
    bit: typeof ON_A | typeof ON_B,
    firstEdge: number,
  ): Expanded {
    const kept: Ring[] = [];
    let capacity = this.splitCount;
    rings.forEach((ring, i) => {
      if (localCounts[i]! === 0) return;
      kept.push(ring);
      capacity += ring.c.length / 2;
    });
    const xy = new Int32Array(capacity * 2);
    const id = new Int32Array(capacity);
    const far = new Uint8Array(capacity);
    const start: number[] = [0];
    const split: boolean[] = [];
    const order: { point: number; t: number }[] = [];
    let k = 0;
    let e = firstEdge;
    this.areaShiftKm2 = 0;
    for (const ring of kept) {
      const { c } = ring;
      const n = c.length;
      const first = k;
      let previousEnd = -1;
      for (let i = 0; i < n; i += 2) {
        const x = c[i]!;
        const y = c[i + 1]!;
        const j = i + 2 === n ? 0 : i + 2;
        xy[2 * k] = x;
        xy[2 * k + 1] = y;
        // The same test as in `gather`, so local edges come up again in the same order.
        if (!this.overlapsWindow(x, y, c[j]!, c[j + 1]!)) {
          id[k] = previousEnd;
          far[k] = 1;
          previousEnd = -1;
          k += 1;
          continue;
        }
        const from = this.eStart[e]!;
        const to = this.eEnd[e]!;
        id[k] = from;
        this.pFlags[from] = this.pFlags[from]! | bit;
        this.pFlags[to] = this.pFlags[to]! | bit;
        k += 1;
        if (this.eSplit[e] !== -1) {
          this.pFlags[from] = this.pFlags[from]! | RECUT;
          this.pFlags[to] = this.pFlags[to]! | RECUT;
          order.length = 0;
          const dx = this.ex1[e]! - x;
          const dy = this.ey1[e]! - y;
          for (let s = this.eSplit[e]!; s !== -1; s = this.splitNext[s]!) {
            const point = this.splitPoint[s]!;
            order.push({ point, t: (this.px[point]! - x) * dx + (this.py[point]! - y) * dy });
          }
          order.sort((p, q) => p.t - q.t || p.point - q.point);
          let last = from;
          let lastSin = sinLat(y);
          const endX = this.ex1[e]!;
          const endSin = sinLat(this.ey1[e]!);
          this.areaShiftKm2 -= edgeAreaKm2(x, lastSin, endX, endSin);
          for (const { point } of order) {
            if (point === last || point === to || point === from) continue;
            const pointSin = sinLat(this.py[point]!);
            this.areaShiftKm2 += edgeAreaKm2(this.px[last]!, lastSin, this.px[point]!, pointSin);
            lastSin = pointSin;
            xy[2 * k] = this.px[point]!;
            xy[2 * k + 1] = this.py[point]!;
            id[k] = point;
            this.pFlags[point] = this.pFlags[point]! | bit | RECUT;
            last = point;
            k += 1;
          }
          this.areaShiftKm2 += edgeAreaKm2(this.px[last]!, lastSin, endX, endSin);
        }
        previousEnd = to;
        e += 1;
      }
      if (previousEnd !== -1 && id[first] === -1) id[first] = previousEnd;
      split.push(k - first !== n / 2);
      start.push(k);
    }
    return { bit, rings: kept, start, split, xy, id, far };
  }

  private overlapsWindow(ax: number, ay: number, bx: number, by: number): boolean {
    const { minX, minY, maxX, maxY } = this.window;
    return (
      (ax < bx ? ax <= maxX && bx >= minX : bx <= maxX && ax >= minX) &&
      (ay < by ? ay <= maxY && by >= minY : by <= maxY && ay >= minY)
    );
  }

  /* ---------------------------------------------------------------- */
  /* Step 3: runs, inside or outside                                   */
  /* ---------------------------------------------------------------- */

  /** Records which boundary edges coincide, and which of them meet at each shared vertex. */
  private connect(a: Expanded, b: Expanded): void {
    this.starNext.length = 0;
    this.starTo.length = 0;
    this.starSign.length = 0;
    this.starBit.length = 0;
    this.pairIndex.clear();
    this.pairA.length = 0;
    this.pairB.length = 0;
    this.pairEnds.length = 0;
    for (const side of [a, b]) {
      const net = side.bit === ON_A ? this.pairA : this.pairB;
      const firstPair = this.pairA.length;
      const touched: number[] = [];
      this.eachLocalEdge(side, (u, v) => {
        const common = this.pFlags[u]! & this.pFlags[v]!;
        if ((common & SHARED) === SHARED) {
          this.addStar(u, v, 1, side.bit);
          this.addStar(v, u, -1, side.bit);
        } else {
          if ((this.pFlags[u]! & SHARED) === SHARED) this.addStar(u, v, 1, side.bit);
          if ((this.pFlags[v]! & SHARED) === SHARED) this.addStar(v, u, -1, side.bit);
          if (!(common & RECUT)) return;
        }
        const at = this.pairAt(u, v);
        net[at] = net[at]! + (u < v ? 1 : -1);
        if (at < firstPair) touched.push(at);
      });
      for (let at = firstPair; at < net.length; at += 1) touched.push(at);
      for (const at of touched) {
        if (net[at] !== 0) continue;
        for (const end of [this.pairEnds[2 * at]!, this.pairEnds[2 * at + 1]!]) {
          this.pFlags[end] = this.pFlags[end]! | FOLD;
        }
      }
    }
  }

  private eachLocalEdge(side: Expanded, visit: (u: number, v: number) => void): void {
    for (let r = 0; r < side.rings.length; r += 1) {
      const first = side.start[r]!;
      const end = side.start[r + 1]!;
      for (let k = first; k < end; k += 1) {
        if (!side.far[k]) visit(side.id[k]!, side.id[k + 1 === end ? first : k + 1]!);
      }
    }
  }

  private addStar(at: number, to: number, sign: number, bit: number): void {
    const entry = this.starNext.length;
    this.starNext.push(this.pStar[at]!);
    this.starTo.push(to);
    this.starSign.push(sign);
    this.starBit.push(bit);
    this.pStar[at] = entry;
  }

  private findPair(u: number, v: number): number | undefined {
    return this.pairIndex.get(Math.min(u, v) * this.pointCount + Math.max(u, v));
  }

  private pairAt(u: number, v: number): number {
    const existing = this.findPair(u, v);
    if (existing !== undefined) return existing;
    const index = this.pairA.length;
    this.pairIndex.set(Math.min(u, v) * this.pointCount + Math.max(u, v), index);
    this.pairA.push(0);
    this.pairB.push(0);
    this.pairEnds.push(u, v);
    return index;
  }

  /**
   * Splits each ring into runs between shared (or folded) vertices and reports their status.
   * A ring that never meets the other boundary is one run with both ids set to -1.
   */
  private classify(
    side: Expanded,
    other: Expanded,
    otherRings: readonly Ring[],
    report: (
      ring: number,
      from: number,
      count: number,
      status: Status,
      startId: number,
      endId: number,
    ) => void,
  ): void {
    const breaks: number[] = [];
    for (let r = 0; r < side.rings.length; r += 1) {
      const first = side.start[r]!;
      const end = side.start[r + 1]!;
      const size = end - first;
      breaks.length = 0;
      let anyFar = false;
      for (let k = first; k < end; k += 1) {
        const id = side.id[k]!;
        if (id !== -1) {
          const flags = this.pFlags[id]!;
          if ((flags & SHARED) === SHARED || flags & FOLD) breaks.push(k - first);
        }
        if (side.far[k]) anyFar = true;
      }
      if (breaks.length === 0) {
        const inside =
          !anyFar && regionContains(otherRings, side.xy[2 * first]!, side.xy[2 * first + 1]!);
        report(r, 0, size, inside ? INSIDE : OUTSIDE, -1, -1);
        continue;
      }
      for (let s = 0; s < breaks.length; s += 1) {
        const from = breaks[s]!;
        const to = s + 1 < breaks.length ? breaks[s + 1]! : breaks[0]! + size;
        const startId = side.id[first + from]!;
        const endId = side.id[first + (to % size)]!;
        const status = this.runStatus(side, first, size, from, to, startId, endId, other, otherRings);
        if (status !== null) report(r, from, to - from, status, startId, endId);
      }
    }
  }

  /** `null` for a boundary that doubles back on itself and therefore encloses nothing. */
  private runStatus(
    side: Expanded,
    first: number,
    size: number,
    from: number,
    to: number,
    startId: number,
    endId: number,
    other: Expanded,
    otherRings: readonly Ring[],
  ): Status | null {
    if (to - from === 1) {
      const at = this.findPair(startId, endId);
      if (at !== undefined) {
        const own = side.bit === ON_A ? this.pairA[at]! : this.pairB[at]!;
        const across = side.bit === ON_A ? this.pairB[at]! : this.pairA[at]!;
        if (own === 0) return null;
        if (across !== 0) return own > 0 === across > 0 ? SAME : OPPOSITE;
      }
    }
    for (let k = from; k < to; k += 1) if (side.far[first + (k % size)]) return OUTSIDE;

    const next = side.id[first + ((from + 1) % size)]!;
    const atStart = this.sectorStatus(startId, next, other.bit);
    if (atStart !== null) return atStart;
    const previous = side.id[first + ((to - 1) % size)]!;
    const atEnd = this.sectorStatus(endId, previous, other.bit);
    if (atEnd !== null) return atEnd;
    // The other region is a collapsed needle here. Ask its rounded shape, not the original:
    // the point may lie in the hair's breadth that rounding closed.
    const x = (this.px[startId]! + this.px[next]!) / 2;
    const y = (this.py[startId]! + this.py[next]!) / 2;
    const rounded = otherRings.filter((ring) => !other.rings.includes(ring));
    other.rings.forEach((_, ring) => rounded.push(makeRing(this.ringSlice(other, ring))));
    return regionContains(rounded, x, y) ? INSIDE : OUTSIDE;
  }

  /** Which side of the other boundary a direction leaving a shared vertex falls on. */
  private sectorStatus(at: number, toward: number, otherBit: number): Status | null {
    const x = this.px[at]!;
    const y = this.py[at]!;
    const dx = this.px[toward]! - x;
    const dy = this.py[toward]! - y;
    let best = -1;
    let bestNet = 0;
    for (let s = this.pStar[at]!; s !== -1; s = this.starNext[s]!) {
      if (this.starBit[s] !== otherBit) continue;
      const to = this.starTo[s]!;
      const vx = this.px[to]! - x;
      const vy = this.py[to]! - y;
      // Edges leaving in one direction form a single boundary, or none if they cancel.
      let net = 0;
      for (let q = this.pStar[at]!; q !== -1; q = this.starNext[q]!) {
        if (this.starBit[q] !== otherBit) continue;
        const wx = this.px[this.starTo[q]!]! - x;
        const wy = this.py[this.starTo[q]!]! - y;
        if (cross(vx, vy, wx, wy) === 0 && vx * wx + vy * wy > 0) net += this.starSign[q]!;
      }
      if (net === 0) continue;
      if (
        best === -1 ||
        isFurtherRound(dx, dy, vx, vy, this.px[best]! - x, this.py[best]! - y)
      ) {
        best = to;
        bestNet = net;
      }
    }
    if (best === -1) return null;
    // Turning clockwise, the first boundary met has this direction on its left if it leaves.
    return bestNet > 0 ? INSIDE : OUTSIDE;
  }

  private runArea(side: Expanded, ring: number, from: number, count: number): number {
    const first = side.start[ring]!;
    const size = side.start[ring + 1]! - first;
    let k = first + (from % size);
    let ax = side.xy[2 * k]!;
    let sinA = sinLat(side.xy[2 * k + 1]!);
    let total = 0;
    for (let i = 0; i < count; i += 1) {
      k = k + 1 === first + size ? first : k + 1;
      const bx = side.xy[2 * k]!;
      const sinB = sinLat(side.xy[2 * k + 1]!);
      total += edgeAreaKm2(ax, sinA, bx, sinB);
      ax = bx;
      sinA = sinB;
    }
    return total;
  }

  private ringSlice(side: Expanded, ring: number): Int32Array {
    return side.xy.slice(2 * side.start[ring]!, 2 * side.start[ring + 1]!);
  }

  /* ---------------------------------------------------------------- */
  /* Step 4: linking runs into rings                                   */
  /* ---------------------------------------------------------------- */

  private link(chains: Chain[], out: Ring[]): void {
    const leaving = new Map<number, Chain[]>();
    for (const chain of chains) {
      const list = leaving.get(chain.startId);
      if (list) list.push(chain);
      else leaving.set(chain.startId, [chain]);
    }
    for (const seed of chains) {
      if (seed.used) continue;
      this.outCount = 0;
      const joints: number[] = [];
      let mixed = false;
      let sourceA = -1;
      let sourceB = -1;
      let chain = seed;
      for (;;) {
        chain.used = true;
        // Where several boundaries meet, the vertex has to stay to keep them touching.
        if (leaving.get(chain.startId)?.length === 1) joints.push(this.outCount);
        if (chain.side.bit === ON_A) {
          if (sourceA !== -1 && sourceA !== chain.ring) mixed = true;
          sourceA = chain.ring;
        } else {
          if (sourceB !== -1 && sourceB !== chain.ring) mixed = true;
          sourceB = chain.ring;
        }
        this.append(chain);
        if (chain.endId === seed.startId && this.nextChain(chain, leaving, seed) === seed) break;
        const next = this.nextChain(chain, leaving, null);
        if (!next) throw new TopologyError("Open boundary while linking an overlay result");
        chain = next;
      }
      this.finishRing(joints, mixed, out);
    }
  }

  /**
   * At a vertex where several boundaries touch, continues along the one that hugs the same
   * wedge of interior, so shapes that only meet at a corner stay separate polygons.
   */
  private nextChain(chain: Chain, leaving: Map<number, Chain[]>, seed: Chain | null): Chain | null {
    const options = leaving.get(chain.endId);
    if (!options) return null;
    if (options.length === 1) {
      const only = options[0]!;
      return only.used && only !== seed ? null : only;
    }
    const x = this.px[chain.endId]!;
    const y = this.py[chain.endId]!;
    const back = this.neighbour(chain, true);
    const backX = chain.side.xy[2 * back]! - x;
    const backY = chain.side.xy[2 * back + 1]! - y;
    let best: Chain | null = null;
    let bestX = 0;
    let bestY = 0;
    for (const option of options) {
      if (option.used && option !== seed) continue;
      const to = this.neighbour(option, false);
      const toX = option.side.xy[2 * to]! - x;
      const toY = option.side.xy[2 * to + 1]! - y;
      if (best === null || isFurtherRound(backX, backY, toX, toY, bestX, bestY)) {
        best = option;
        bestX = toX;
        bestY = toY;
      }
    }
    return best;
  }

  /** Index of the vertex next to a chain's start, or to its end when `atEnd`. */
  private neighbour(chain: Chain, atEnd: boolean): number {
    const { side, ring, from, count, reversed } = chain;
    const first = side.start[ring]!;
    const size = side.start[ring + 1]! - first;
    const offset = atEnd !== reversed ? from + count - 1 : from + 1;
    return first + (offset % size);
  }

  private append(chain: Chain): void {
    const { side, ring, from, count, reversed } = chain;
    const need = this.outCount + count;
    if (need > this.outId.length) {
      this.outId = grow(this.outId, need);
      this.outXY = grow(this.outXY, this.outId.length * 2);
    }
    const first = side.start[ring]!;
    const size = side.start[ring + 1]! - first;
    if (reversed) {
      for (let i = 0; i < count; i += 1) {
        const k = first + ((from + count - i) % size);
        this.outXY[2 * (this.outCount + i)] = side.xy[2 * k]!;
        this.outXY[2 * (this.outCount + i) + 1] = side.xy[2 * k + 1]!;
        this.outId[this.outCount + i] = side.id[k]!;
      }
    } else {
      const begin = first + from;
      const head = Math.min(count, size - from);
      this.outXY.set(side.xy.subarray(2 * begin, 2 * (begin + head)), 2 * this.outCount);
      this.outId.set(side.id.subarray(begin, begin + head), this.outCount);
      if (head < count) {
        const at = this.outCount + head;
        this.outXY.set(side.xy.subarray(2 * first, 2 * (first + count - head)), 2 * at);
        this.outId.set(side.id.subarray(first, first + count - head), at);
      }
    }
    this.outCount = need;
  }

  /** A ring that never met the other boundary: reused as it is unless rounding re-cut it. */
  private emitWhole(side: Expanded, ring: number, reversed: boolean, out: Ring[]): void {
    if (!side.split[ring]) {
      const whole = side.rings[ring]!;
      out.push(reversed ? reverseRing(whole) : whole);
      return;
    }
    const count = side.start[ring + 1]! - side.start[ring]!;
    this.outCount = 0;
    this.append({ side, ring, from: 0, count, reversed, startId: -1, endId: -1, used: true });
    this.finishRing([], false, out);
  }

  private finishRing(joints: readonly number[], mixed: boolean, out: Ring[]): void {
    this.dropStraightJoints(joints);
    const n = this.outCount;
    if (n < 3) return;
    if (mixed) {
      // Rings from different places were joined and may touch far from the brush.
      for (let k = 0; k < n; k += 1) {
        if (this.outId[k] === -1) {
          this.outId[k] = this.intern(this.outXY[2 * k]!, this.outXY[2 * k + 1]!);
        }
      }
    }
    this.ringSerial += 1;
    let repeats = false;
    for (let k = 0; k < n; k += 1) {
      const id = this.outId[k]!;
      if (id === -1) continue;
      if (this.pSeen[id] === this.ringSerial) {
        repeats = true;
        break;
      }
      this.pSeen[id] = this.ringSerial;
    }
    if (!repeats) {
      this.emit(this.outXY.slice(0, 2 * n), out);
      return;
    }
    // Cut the loop wherever it returns to a vertex, leaving only simple rings.
    const stack: number[] = [];
    const position = new Map<number, number>();
    for (let k = 0; k < n; k += 1) {
      const id = this.outId[k]!;
      const at = id === -1 ? undefined : position.get(id);
      if (at !== undefined) {
        this.emitLoop(stack.splice(at), position, out);
      }
      if (id !== -1) position.set(id, stack.length);
      stack.push(k);
    }
    this.emitLoop(stack, position, out);
  }

  private emitLoop(loop: readonly number[], position: Map<number, number>, out: Ring[]): void {
    const c = new Int32Array(loop.length * 2);
    loop.forEach((k, i) => {
      c[2 * i] = this.outXY[2 * k]!;
      c[2 * i + 1] = this.outXY[2 * k + 1]!;
      position.delete(this.outId[k]!);
    });
    this.emit(c, out);
  }

  private emit(c: Int32Array, out: Ring[]): void {
    if (c.length < 6) return;
    const ring = makeRing(c);
    if (ring.area2 === 0) return;
    if (isSliver(ring)) this.areaShiftKm2 -= ringAreaKm2(ring);
    else out.push(ring);
  }

  /**
   * Removes joints that no longer turn, such as the marks left where a stroke crossed a
   * border that was later restored. Without this, repainting an area would keep adding points.
   */
  private dropStraightJoints(joints: readonly number[]): void {
    const n = this.outCount;
    let removed = 0;
    let lastRemoved = -2;
    for (const k of joints) {
      if (n - removed <= 3) break;
      if (k - 1 === lastRemoved || (k === n - 1 && this.outId[0] === -2)) continue;
      const p = k === 0 ? n - 1 : k - 1;
      const q = k === n - 1 ? 0 : k + 1;
      if (this.outId[q] === -2) continue;
      if (!this.isStraight(p, k, q)) continue;
      const sinP = sinLat(this.outXY[2 * p + 1]!);
      const sinK = sinLat(this.outXY[2 * k + 1]!);
      const sinQ = sinLat(this.outXY[2 * q + 1]!);
      this.areaShiftKm2 +=
        edgeAreaKm2(this.outXY[2 * p]!, sinP, this.outXY[2 * q]!, sinQ) -
        edgeAreaKm2(this.outXY[2 * p]!, sinP, this.outXY[2 * k]!, sinK) -
        edgeAreaKm2(this.outXY[2 * k]!, sinK, this.outXY[2 * q]!, sinQ);
      this.outId[k] = -2;
      lastRemoved = k;
      removed += 1;
    }
    if (removed === 0) return;
    let w = 0;
    for (let k = 0; k < n; k += 1) {
      if (this.outId[k] === -2) continue;
      this.outId[w] = this.outId[k]!;
      this.outXY[2 * w] = this.outXY[2 * k]!;
      this.outXY[2 * w + 1] = this.outXY[2 * k + 1]!;
      w += 1;
    }
    this.outCount = w;
  }

  private isStraight(p: number, k: number, q: number): boolean {
    const ax = this.outXY[2 * p]!;
    const ay = this.outXY[2 * p + 1]!;
    const x = this.outXY[2 * k]!;
    const y = this.outXY[2 * k + 1]!;
    const bx = this.outXY[2 * q]!;
    const by = this.outXY[2 * q + 1]!;
    const dx = bx - ax;
    const dy = by - ay;
    const limit = Math.max(Math.abs(dx), Math.abs(dy));
    const off = cross(dx, dy, x - ax, y - ay);
    if (off > limit || off < -limit) return false;
    if ((x - ax) * (bx - x) + (y - ay) * (by - y) <= 0) return false;
    // Straightening moves the edge by up to one unit: make sure nothing is that close.
    this.visit(ax, ay, bx, by);
    for (let v = 0; v < this.visitedCount; v += 1) {
      for (let i = this.cellPoints[this.visited[v]!]!; i !== -1; i = this.pNext[i]!) {
        const ix = this.px[i]!;
        const iy = this.py[i]!;
        if ((ix === ax && iy === ay) || (ix === x && iy === y) || (ix === bx && iy === by)) continue;
        if ((ix - ax) * (bx - ix) + (iy - ay) * (by - iy) < 0) continue;
        const near = cross(dx, dy, ix - ax, iy - ay);
        if (near <= 3 * limit && near >= -3 * limit) return false;
      }
    }
    return true;
  }
}

/** Counter-clockwise order from a base direction; the base direction itself counts as last. */
function quadrantFrom(dx: number, dy: number, vx: number, vy: number): number {
  const side = cross(dx, dy, vx, vy);
  if (side > 0) return 0;
  if (side < 0) return 2;
  return dx * vx + dy * vy > 0 ? 3 : 1;
}

/** Whether `v` lies further counter-clockwise from `d` than `w`, i.e. is met first clockwise. */
function isFurtherRound(
  dx: number,
  dy: number,
  vx: number,
  vy: number,
  wx: number,
  wy: number,
): boolean {
  const v = quadrantFrom(dx, dy, vx, vy);
  const w = quadrantFrom(dx, dy, wx, wy);
  if (v !== w) return v > w;
  return cross(wx, wy, vx, vy) > 0;
}

const arrangement = new Arrangement();

/**
 * Combines two regions. Coordinates away from their shared window come out bit-identical.
 * Throws {@link TopologyError} when the input is too damaged to link back together.
 */
export function overlay(subject: Region, clip: Region, op: OverlayOp): OverlayResult {
  if (clip.length === 0) {
    return { region: op === "intersection" ? EMPTY_REGION : subject, deltaKm2: 0 };
  }
  if (subject.length === 0) {
    if (op === "union") return { region: clip, deltaKm2: regionAreaKm2(clip) };
    return { region: subject, deltaKm2: 0 };
  }
  return arrangement.run(subject, clip, op);
}
