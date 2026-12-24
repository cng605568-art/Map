import type { Position } from "geojson";
import { pointInRings } from "./overlay";

/** Shared border graph nodes: the overlay's own vertices followed by this step's cut points. */
export interface NodeSource {
  base: Position[];
  extra: Position[];
}

interface Ring {
  points: Position[];
  /** Signed, square degrees. */
  area: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** Below about 100 m²: numerical dust, not land. */
const MIN_RING_AREA = 1e-8;

/**
 * Joins directed border pieces (owner on the left) into polygons. Keeps scratch space and the
 * rings that did not move since the last step, so repeated calls stay cheap and those rings keep
 * the very same coordinate arrays.
 */
export class RingBuilder {
  private first = new Int32Array(0);
  private stamp = new Int32Array(0);
  private position = new Int32Array(0);
  private run = 0;
  private readonly settled = new Map<string, Ring>();

  build(tails: number[], tips: number[], nodes: NodeSource): Position[][][] {
    const total = nodes.base.length + nodes.extra.length;
    if (this.first.length < total) {
      const size = Math.ceil(total * 1.25);
      this.first = new Int32Array(size);
      this.stamp = new Int32Array(size);
      this.position = new Int32Array(size);
      this.run = 0;
    }
    this.run++;
    const { first, stamp, run } = this;
    const count = tails.length;
    const sibling = new Int32Array(count).fill(-1);
    for (let e = 0; e < count; e++) {
      const v = tails[e]!;
      if (stamp[v] === run) sibling[e] = first[v]!;
      else stamp[v] = run;
      first[v] = e;
    }

    const at = (v: number): Position =>
      v < nodes.base.length ? nodes.base[v]! : nodes.extra[v - nodes.base.length]!;
    const used = new Uint8Array(count);
    const outers: Ring[] = [];
    const holes: Ring[] = [];

    for (let e0 = 0; e0 < count; e0++) {
      if (used[e0]) continue;
      const walk: number[] = [];
      let e = e0;
      for (;;) {
        used[e] = 1;
        const from = tails[e]!;
        walk.push(from);
        const v = tips[e]!;
        if (v === tails[e0]) break;
        const follow = this.follow(from, v, tips, sibling, used, at);
        if (follow < 0) throw new Error("open border");
        e = follow;
      }
      this.splitLoops(walk, nodes, at, outers, holes);
    }
    return assemble(outers, holes);
  }

  /** The unused border leaving `v` that turns hardest towards the owner's side. */
  private follow(
    from: number,
    v: number,
    tips: number[],
    sibling: Int32Array,
    used: Uint8Array,
    at: (v: number) => Position,
  ): number {
    if (this.stamp[v] !== this.run) return -1;
    let only = -1;
    let options = 0;
    for (let e = this.first[v]!; e >= 0; e = sibling[e]!) {
      if (used[e]) continue;
      options++;
      only = e;
    }
    if (options <= 1) return only;
    const here = at(v);
    const back = angleTo(here, at(from));
    let best = -1;
    let bestTurn = Infinity;
    for (let e = this.first[v]!; e >= 0; e = sibling[e]!) {
      if (used[e]) continue;
      let turn = back - angleTo(here, at(tips[e]!));
      if (turn <= 1e-12) turn += 2 * Math.PI;
      if (turn >= bestTurn) continue;
      bestTurn = turn;
      best = e;
    }
    return best;
  }

  /** A walk that touches itself at a point becomes separate simple rings. */
  private splitLoops(
    walk: number[],
    nodes: NodeSource,
    at: (v: number) => Position,
    outers: Ring[],
    holes: Ring[],
  ): void {
    const { position } = this;
    const stack: number[] = [];
    const emit = (loop: number[]) => {
      const ring = this.toRing(loop, nodes, at);
      if (!ring) return;
      if (ring.area > 0) outers.push(ring);
      else holes.push(ring);
    };
    for (const v of walk) {
      if (stack[position[v]!] === v) emit(stack.splice(position[v]!));
      position[v] = stack.length;
      stack.push(v);
    }
    emit(stack);
  }

  private toRing(loop: number[], nodes: NodeSource, at: (v: number) => Position): Ring | null {
    if (loop.length < 3) return null;
    // Start at the lowest id so an untouched ring keeps the starting point it was drawn with.
    let start = 0;
    let highest = loop[0]!;
    for (let i = 1; i < loop.length; i++) {
      if (loop[i]! < loop[start]!) start = i;
      if (loop[i]! > highest) highest = loop[i]!;
    }
    const fixed = highest < nodes.base.length;
    let key = "";
    if (fixed) {
      let h1 = 0x811c9dc5;
      let h2 = 0x1b873593;
      for (let i = 0; i < loop.length; i++) {
        const v = loop[(start + i) % loop.length]!;
        h1 = Math.imul(h1 ^ v, 0x01000193);
        h2 = Math.imul(h2 ^ v, 0x5bd1e995) + (h1 >>> 15);
      }
      key = `${loop.length}:${h1 >>> 0}:${h2 >>> 0}`;
      const known = this.settled.get(key);
      if (known) return known;
    }
    const points: Position[] = [];
    let area = 0;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const origin = at(loop[start]!);
    let previous = origin;
    for (let i = 0; i < loop.length; i++) {
      const p = at(loop[(start + i) % loop.length]!);
      points.push(p);
      const x = p[0]!;
      const y = p[1]!;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      area +=
        (previous[0]! - origin[0]!) * (y - origin[1]!) -
        (x - origin[0]!) * (previous[1]! - origin[1]!);
      previous = p;
    }
    points.push(origin);
    area /= 2;
    if (Math.abs(area) < MIN_RING_AREA) return null;
    const ring: Ring = { points, area, minX, minY, maxX, maxY };
    if (fixed) this.settled.set(key, ring);
    return ring;
  }
}

function angleTo(from: Position, to: Position): number {
  return Math.atan2(to[1]! - from[1]!, to[0]! - from[0]!);
}

function assemble(outers: Ring[], holes: Ring[]): Position[][][] {
  const polygons = outers.map((ring) => [ring.points]);
  for (const hole of holes) {
    // Rings may touch at a vertex, so test the middle of an edge.
    const a = hole.points[0]!;
    const b = hole.points[1]!;
    const x = (a[0]! + b[0]!) / 2;
    const y = (a[1]! + b[1]!) / 2;
    let owner = -1;
    for (let i = 0; i < outers.length; i++) {
      const outer = outers[i]!;
      if (x < outer.minX || x > outer.maxX || y < outer.minY || y > outer.maxY) continue;
      if (outer.area <= -hole.area) continue;
      if (owner >= 0 && outer.area >= outers[owner]!.area) continue;
      if (pointInRings(x, y, [outer.points])) owner = i;
    }
    if (owner >= 0) polygons[owner]!.push(hole.points);
  }
  return polygons;
}
