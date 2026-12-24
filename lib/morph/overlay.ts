import type { Position } from "geojson";

/**
 * Planar overlay of two territory states.
 *
 * Every border of `from` and `to` is snapped and noded into one shared edge graph, and each side
 * of each edge learns who owns that face before and after. All in-between geometry is then read
 * off this graph, so neighbours always share exact vertices: no overlaps, no slivers, no seams.
 */

export const NEUTRAL = -1;
const UNKNOWN = -2;

/** About 15 cm: absorbs coordinate rounding between keyframes, far below anything visible. */
const SNAP = 1.5e-6;
const SNAP_SQ = SNAP * SNAP;
const MAX_NODING_PASSES = 8;

export interface OverlayLayer {
  faction: number;
  /** 0 = before, 1 = after. */
  state: 0 | 1;
  polygons: Position[][][];
}

/**
 * Half-edge `2e` runs a -> b along edge `e` and `2e + 1` runs b -> a. Per-half-edge arrays
 * describe the face on its LEFT.
 */
export interface Overlay {
  positions: Position[];
  edgeA: Int32Array;
  edgeB: Int32Array;
  edgeCount: number;
  /** Boundary cycle each half-edge belongs to. */
  cycle: Int32Array;
  /** Signed area of the cycle, square degrees. Negative cycles are the outside of an island. */
  cycleArea: Float64Array;
  /** Owner of the face a cycle bounds. */
  cycleFrom: Int32Array;
  cycleTo: Int32Array;
}

/** Merges points closer than SNAP, keeping the first one seen (the `from` state goes in first). */
export class VertexPool {
  readonly positions: Position[] = [];
  readonly xs: number[] = [];
  readonly ys: number[] = [];
  private readonly cells = new Map<number, number>();
  private readonly nextInCell: number[] = [];

  private key(cx: number, cy: number): number {
    return cx * 67108864 + cy;
  }

  add(x: number, y: number, source?: Position): number {
    const size = SNAP * 2;
    const cx = Math.floor((x + 200) / size);
    const cy = Math.floor((y + 100) / size);
    // Only the neighbours on the near side of the cell can hold a point within SNAP.
    const nx = (x + 200) / size - cx < 0.5 ? cx - 1 : cx + 1;
    const ny = (y + 100) / size - cy < 0.5 ? cy - 1 : cy + 1;
    const found =
      this.find(cx, cy, x, y) ??
      this.find(nx, cy, x, y) ??
      this.find(cx, ny, x, y) ??
      this.find(nx, ny, x, y);
    if (found !== null) return found;
    const id = this.xs.length;
    this.xs.push(x);
    this.ys.push(y);
    this.positions.push(source ?? [x, y]);
    const key = this.key(cx, cy);
    this.nextInCell.push(this.cells.get(key) ?? -1);
    this.cells.set(key, id);
    return id;
  }

  /** Whether a vertex already exists at this point. */
  has(x: number, y: number): boolean {
    const size = SNAP * 2;
    const cx = Math.floor((x + 200) / size);
    const cy = Math.floor((y + 100) / size);
    for (let i = -1; i <= 1; i++)
      for (let j = -1; j <= 1; j++) if (this.find(cx + i, cy + j, x, y) !== null) return true;
    return false;
  }

  private find(cx: number, cy: number, x: number, y: number): number | null {
    let id = this.cells.get(this.key(cx, cy)) ?? -1;
    while (id >= 0) {
      const dx = this.xs[id]! - x;
      const dy = this.ys[id]! - y;
      if (dx * dx + dy * dy <= SNAP_SQ) return id;
      id = this.nextInCell[id]!;
    }
    return null;
  }
}

/** Twice the signed area; positive when counter-clockwise. */
export function signedArea2(ring: Position[]): number {
  let sum = 0;
  const origin = ring[0];
  if (!origin) return 0;
  const ox = origin[0]!;
  const oy = origin[1]!;
  for (let i = 0, n = ring.length; i < n; i++) {
    const p = ring[i]!;
    const q = ring[i + 1 === n ? 0 : i + 1]!;
    sum += (p[0]! - ox) * (q[1]! - oy) - (q[0]! - ox) * (p[1]! - oy);
  }
  return sum;
}

/** Directed segments with the owner's interior on the left. */
interface Segments {
  a: number[];
  b: number[];
  /** faction * 2 + state */
  slot: number[];
}

function collectSegments(layers: OverlayLayer[], pool: VertexPool): Segments {
  const segments: Segments = { a: [], b: [], slot: [] };
  for (const layer of layers) {
    const slot = layer.faction * 2 + layer.state;
    for (const polygon of layer.polygons) {
      for (let r = 0; r < polygon.length; r++) {
        const ring = polygon[r]!;
        const area = signedArea2(ring);
        if (ring.length < 3 || area === 0) continue;
        const forward = r === 0 ? area > 0 : area < 0;
        let previous = -1;
        let first = -1;
        for (const point of ring) {
          const x = point[0]!;
          const y = point[1]!;
          if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
          const id = pool.add(x, y, point);
          if (previous >= 0 && id !== previous) push(segments, previous, id, slot, forward);
          if (first < 0) first = id;
          previous = id;
        }
        if (previous !== first) push(segments, previous, first, slot, forward);
      }
    }
  }
  return segments;
}

function push(segments: Segments, a: number, b: number, slot: number, forward: boolean): void {
  segments.a.push(forward ? a : b);
  segments.b.push(forward ? b : a);
  segments.slot.push(slot);
}

interface UniqueEdges {
  a: number[];
  b: number[];
  /** a * stride + b, with a < b, to the index in the arrays above. */
  index: Map<number, number>;
}

function edgeKey(a: number, b: number): number {
  return a < b ? a * 67108864 + b : b * 67108864 + a;
}

function uniqueEdges(segments: Segments): UniqueEdges {
  const edges: UniqueEdges = { a: [], b: [], index: new Map() };
  for (let i = 0; i < segments.a.length; i++) {
    const a = segments.a[i]!;
    const b = segments.b[i]!;
    const key = edgeKey(a, b);
    if (edges.index.has(key)) continue;
    edges.index.set(key, edges.a.length);
    edges.a.push(Math.min(a, b));
    edges.b.push(Math.max(a, b));
  }
  return edges;
}

/** Splits every edge at crossings and at vertices lying on it, until nothing is left to split. */
function node(initial: Segments, pool: VertexPool): Segments {
  let segments = initial;
  let settled = new Set<number>();
  for (let pass = 0; pass < MAX_NODING_PASSES; pass++) {
    const edges = uniqueEdges(segments);
    const splits = findSplits(edges, pool, settled);
    if (splits.size === 0) break;
    settled = new Set();
    for (const [key, e] of edges.index) if (!splits.has(e)) settled.add(key);
    segments = applySplits(segments, edges, splits, pool);
  }
  return segments;
}

function findSplits(
  edges: UniqueEdges,
  pool: VertexPool,
  settled: Set<number>,
): Map<number, number[]> {
  const count = edges.a.length;
  const splits = new Map<number, number[]>();
  if (count === 0) return splits;
  const { xs, ys } = pool;
  const fresh = new Uint8Array(count);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [key, e] of edges.index) {
    fresh[e] = settled.has(key) ? 0 : 1;
    for (const v of [edges.a[e]!, edges.b[e]!]) {
      minX = Math.min(minX, xs[v]!);
      maxX = Math.max(maxX, xs[v]!);
      minY = Math.min(minY, ys[v]!);
      maxY = Math.max(maxY, ys[v]!);
    }
  }
  const cell = Math.max(Math.sqrt(((maxX - minX) * (maxY - minY)) / count), 1e-3);
  const nx = Math.min(2048, Math.floor((maxX - minX) / cell) + 1);
  const ny = Math.min(2048, Math.floor((maxY - minY) / cell) + 1);
  const toX = (x: number) => Math.min(nx - 1, Math.max(0, Math.floor((x - minX) / cell)));
  const toY = (y: number) => Math.min(ny - 1, Math.max(0, Math.floor((y - minY) / cell)));

  // Linked lists per cell: far lighter than one array each.
  const head = new Int32Array(nx * ny).fill(-1);
  const itemEdge: number[] = [];
  const itemNext: number[] = [];

  const split = (e: number, v: number) => {
    const list = splits.get(e);
    if (!list) splits.set(e, [v]);
    else if (!list.includes(v)) list.push(v);
  };

  const onEdge = (e: number, v: number): boolean => {
    const a = edges.a[e]!;
    const b = edges.b[e]!;
    if (v === a || v === b) return false;
    const ax = xs[a]!;
    const ay = ys[a]!;
    const dx = xs[b]! - ax;
    const dy = ys[b]! - ay;
    const px = xs[v]! - ax;
    const py = ys[v]! - ay;
    const lengthSq = dx * dx + dy * dy;
    const cross = dx * py - dy * px;
    if (cross * cross > SNAP_SQ * lengthSq) return false;
    const along = px * dx + py * dy;
    return along > 0 && along < lengthSq;
  };

  const test = (e: number, f: number) => {
    const ea = edges.a[e]!;
    const eb = edges.b[e]!;
    const fa = edges.a[f]!;
    const fb = edges.b[f]!;
    if (Math.max(xs[ea]!, xs[eb]!) + SNAP < Math.min(xs[fa]!, xs[fb]!)) return;
    if (Math.max(xs[fa]!, xs[fb]!) + SNAP < Math.min(xs[ea]!, xs[eb]!)) return;
    if (Math.max(ys[ea]!, ys[eb]!) + SNAP < Math.min(ys[fa]!, ys[fb]!)) return;
    if (Math.max(ys[fa]!, ys[fb]!) + SNAP < Math.min(ys[ea]!, ys[eb]!)) return;
    const splitIfOn = (edge: number, v: number): boolean => {
      if (!onEdge(edge, v)) return false;
      split(edge, v);
      return true;
    };
    const touches = [splitIfOn(e, fa), splitIfOn(e, fb), splitIfOn(f, ea), splitIfOn(f, eb)];
    if (touches.includes(true) || ea === fa || ea === fb || eb === fa || eb === fb) return;
    const ex = xs[eb]! - xs[ea]!;
    const ey = ys[eb]! - ys[ea]!;
    const fx = xs[fb]! - xs[fa]!;
    const fy = ys[fb]! - ys[fa]!;
    const wx = xs[fa]! - xs[ea]!;
    const wy = ys[fa]! - ys[ea]!;
    const denominator = ex * fy - ey * fx;
    if (denominator === 0) return;
    const t = (wx * fy - wy * fx) / denominator;
    const u = (wx * ey - wy * ex) / denominator;
    if (t <= 0 || t >= 1 || u <= 0 || u >= 1) return;
    const v = pool.add(xs[ea]! + ex * t, ys[ea]! + ey * t);
    if (v !== ea && v !== eb) split(e, v);
    if (v !== fa && v !== fb) split(f, v);
  };

  for (let e = 0; e < count; e++) {
    const ax = xs[edges.a[e]!]!;
    const ay = ys[edges.a[e]!]!;
    const bx = xs[edges.b[e]!]!;
    const by = ys[edges.b[e]!]!;
    const row0 = toY(Math.min(ay, by) - SNAP);
    const row1 = toY(Math.max(ay, by) + SNAP);
    for (let row = row0; row <= row1; row++) {
      let x0 = Math.min(ax, bx);
      let x1 = Math.max(ax, bx);
      if (row1 > row0 && ay !== by) {
        const low = minY + row * cell - SNAP;
        const high = minY + (row + 1) * cell + SNAP;
        const s = ax + ((bx - ax) * (Math.min(Math.max(low, Math.min(ay, by)), Math.max(ay, by)) - ay)) / (by - ay);
        const t = ax + ((bx - ax) * (Math.max(Math.min(high, Math.max(ay, by)), Math.min(ay, by)) - ay)) / (by - ay);
        x0 = Math.min(s, t);
        x1 = Math.max(s, t);
      }
      const col1 = toX(x1 + SNAP);
      for (let col = toX(x0 - SNAP); col <= col1; col++) {
        const c = row * nx + col;
        for (let item = head[c]!; item >= 0; item = itemNext[item]!) {
          const f = itemEdge[item]!;
          if (f !== e && (fresh[e] || fresh[f])) test(e, f);
        }
        itemEdge.push(e);
        itemNext.push(head[c]!);
        head[c] = itemEdge.length - 1;
      }
    }
  }
  return splits;
}

function applySplits(
  segments: Segments,
  edges: UniqueEdges,
  splits: Map<number, number[]>,
  pool: VertexPool,
): Segments {
  const { xs, ys } = pool;
  for (const [e, list] of splits) {
    const a = edges.a[e]!;
    const dx = xs[edges.b[e]!]! - xs[a]!;
    const dy = ys[edges.b[e]!]! - ys[a]!;
    const along = (v: number) => (xs[v]! - xs[a]!) * dx + (ys[v]! - ys[a]!) * dy;
    list.sort((p, q) => along(p) - along(q));
  }
  const out: Segments = { a: [], b: [], slot: [] };
  for (let i = 0; i < segments.a.length; i++) {
    const a = segments.a[i]!;
    const b = segments.b[i]!;
    const slot = segments.slot[i]!;
    const list = splits.get(edges.index.get(edgeKey(a, b))!);
    if (!list) {
      push(out, a, b, slot, true);
      continue;
    }
    let previous = a;
    for (let k = 0; k < list.length; k++) {
      const v = list[a < b ? k : list.length - 1 - k]!;
      if (v !== previous) push(out, previous, v, slot, true);
      previous = v;
    }
    if (previous !== b) push(out, previous, b, slot, true);
  }
  return out;
}

export function buildOverlay(layers: OverlayLayer[], factionCount: number): Overlay {
  const pool = new VertexPool();
  const segments = node(collectSegments(layers, pool), pool);
  const { xs, ys } = pool;
  const edges = uniqueEdges(segments);
  const edgeCount = edges.a.length;
  const edgeA = Int32Array.from(edges.a);
  const edgeB = Int32Array.from(edges.b);

  // Who lies on each side: +1 where the owner is left of a -> b, -1 where it is on the right.
  // Opposite borders of one faction cancel out, which is what dissolves internal seams.
  const sides = new Map<number, number>();
  for (let i = 0; i < segments.a.length; i++) {
    const a = segments.a[i]!;
    const b = segments.b[i]!;
    const key = edges.index.get(edgeKey(a, b))! * factionCount * 2 + segments.slot[i]!;
    sides.set(key, (sides.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  const sideOwner: [Int32Array, Int32Array] = [
    new Int32Array(edgeCount * 2).fill(UNKNOWN),
    new Int32Array(edgeCount * 2).fill(UNKNOWN),
  ];
  for (const [key, balance] of sides) {
    if (balance === 0) continue;
    const slot = key % (factionCount * 2);
    const owners = sideOwner[(slot % 2) as 0 | 1];
    const e = Math.floor(key / (factionCount * 2));
    const near = balance > 0 ? 2 * e : 2 * e + 1;
    owners[near] = slot >> 1;
    if (owners[near ^ 1] === UNKNOWN) owners[near ^ 1] = NEUTRAL;
  }

  const next = linkFaces(edgeA, edgeB, xs, ys);
  const cycle = new Int32Array(edgeCount * 2).fill(-1);
  const areas: number[] = [];
  const cycleStart: number[] = [];
  for (let h = 0; h < cycle.length; h++) {
    if (cycle[h] !== -1) continue;
    const id = areas.length;
    const ox = xs[edgeA[h >> 1]!]!;
    const oy = ys[edgeA[h >> 1]!]!;
    let area = 0;
    let at = h;
    do {
      cycle[at] = id;
      const tail = at & 1 ? edgeB[at >> 1]! : edgeA[at >> 1]!;
      const tip = at & 1 ? edgeA[at >> 1]! : edgeB[at >> 1]!;
      area += (xs[tail]! - ox) * (ys[tip]! - oy) - (xs[tip]! - ox) * (ys[tail]! - oy);
      at = next[at]!;
    } while (at !== h);
    areas.push(area / 2);
    cycleStart.push(h);
  }

  const overlay: Overlay = {
    positions: pool.positions,
    edgeA,
    edgeB,
    edgeCount,
    cycle,
    cycleArea: Float64Array.from(areas),
    cycleFrom: new Int32Array(0),
    cycleTo: new Int32Array(0),
  };
  overlay.cycleFrom = labelCycles(overlay, next, cycleStart, sideOwner[0], layers, 0);
  overlay.cycleTo = labelCycles(overlay, next, cycleStart, sideOwner[1], layers, 1);
  return overlay;
}

/** For each half-edge, the next one around the face on its left. */
function linkFaces(
  edgeA: Int32Array,
  edgeB: Int32Array,
  xs: number[],
  ys: number[],
): Int32Array {
  const halfCount = edgeA.length * 2;
  const start = new Int32Array(xs.length + 1);
  const tailOf = (h: number) => (h & 1 ? edgeB[h >> 1]! : edgeA[h >> 1]!);
  for (let h = 0; h < halfCount; h++) start[tailOf(h) + 1]!++;
  for (let v = 0; v < xs.length; v++) start[v + 1]! += start[v]!;
  const fill = start.slice();
  const outgoing = new Int32Array(halfCount);
  const angle = new Float64Array(halfCount);
  for (let h = 0; h < halfCount; h++) {
    const tail = tailOf(h);
    const tip = tailOf(h ^ 1);
    angle[h] = Math.atan2(ys[tip]! - ys[tail]!, xs[tip]! - xs[tail]!);
    outgoing[fill[tail]!++] = h;
  }
  const next = new Int32Array(halfCount);
  for (let v = 0; v < xs.length; v++) {
    const from = start[v]!;
    const to = start[v + 1]!;
    const around = outgoing.subarray(from, to);
    if (around.length > 2) around.sort((p, q) => angle[p]! - angle[q]!);
    else if (around.length === 2 && angle[around[0]!]! > angle[around[1]!]!) around.reverse();
    // Arriving along twin(h), the face on the left continues with the next edge clockwise.
    for (let i = 0; i < around.length; i++) {
      next[around[i]! ^ 1] = around[i === 0 ? around.length - 1 : i - 1]!;
    }
  }
  return next;
}

function labelCycles(
  overlay: Overlay,
  next: Int32Array,
  cycleStart: number[],
  sideOwner: Int32Array,
  layers: OverlayLayer[],
  state: 0 | 1,
): Int32Array {
  const { positions, edgeA, edgeB } = overlay;
  const labels = new Int32Array(cycleStart.length);
  const votes = new Map<number, number>();
  for (let c = 0; c < cycleStart.length; c++) {
    votes.clear();
    const first = cycleStart[c]!;
    let h = first;
    do {
      const owner = sideOwner[h]!;
      if (owner !== UNKNOWN) {
        const a = positions[edgeA[h >> 1]!]!;
        const b = positions[edgeB[h >> 1]!]!;
        const length = Math.abs(a[0]! - b[0]!) + Math.abs(a[1]! - b[1]!);
        votes.set(owner, (votes.get(owner) ?? 0) + length);
      }
      h = next[h]!;
    } while (h !== first);
    let best = UNKNOWN;
    let weight = -1;
    for (const [owner, length] of votes) {
      if (length <= weight) continue;
      best = owner;
      weight = length;
    }
    if (best === UNKNOWN) {
      // No border of this state touches the face: it lies wholly inside or outside someone.
      const a = positions[edgeA[first >> 1]!]!;
      const b = positions[edgeB[first >> 1]!]!;
      const dx = first & 1 ? a[0]! - b[0]! : b[0]! - a[0]!;
      const dy = first & 1 ? a[1]! - b[1]! : b[1]! - a[1]!;
      const nudge = Math.min(0.05, (4 * SNAP) / Math.hypot(dx, dy));
      const x = (a[0]! + b[0]!) / 2 - dy * nudge;
      const y = (a[1]! + b[1]!) / 2 + dx * nudge;
      best = ownerAt(x, y, layers, state);
    }
    labels[c] = best;
  }
  return labels;
}

function ownerAt(x: number, y: number, layers: OverlayLayer[], state: 0 | 1): number {
  for (const layer of layers) {
    if (layer.state !== state) continue;
    for (const polygon of layer.polygons) if (pointInRings(x, y, polygon)) return layer.faction;
  }
  return NEUTRAL;
}

/** Even-odd test across all rings, so holes need no special case. */
export function pointInRings(x: number, y: number, rings: Position[][]): boolean {
  let inside = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const p = ring[i]!;
      const q = ring[j]!;
      if (p[1]! > y !== q[1]! > y && x < ((q[0]! - p[0]!) * (y - p[1]!)) / (q[1]! - p[1]!) + p[0]!) {
        inside = !inside;
      }
    }
  }
  return inside;
}
