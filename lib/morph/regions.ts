import { NEUTRAL, type Overlay } from "./overlay";

/**
 * One connected piece of land that changes hands and is swept by a single front.
 *
 * A piece won by a faction grows out of that faction's land. A piece that falls to nobody is the
 * same thing played backwards: its old owner's front falls back until it reaches the new border.
 */
export interface Region {
  /** The faction whose land the front is anchored to. */
  anchor: number;
  /** True when the anchor is retreating, so the front runs from the far side towards it. */
  retreat: boolean;
  /** Every edge with this region on at least one side. */
  edges: number[];
  /** Half-edges on the outline, region on the left. */
  outline: number[];
  /** Outline half-edges where the front starts. */
  seeds: number[];
  /** Outline half-edges where the front has to stop: the new line against whoever still fights on. */
  goals: number[];
  /** Square degrees; only used to rank and filter. */
  area: number;
}

export interface Regions {
  list: Region[];
  /** Region index per cycle, or -1 when the face keeps its owner. */
  ofCycle: Int32Array;
}

class UnionFind {
  private readonly parent: Int32Array;
  constructor(size: number) {
    this.parent = Int32Array.from({ length: size }, (_, i) => i);
  }
  find(i: number): number {
    let root = i;
    while (this.parent[root] !== root) root = this.parent[root]!;
    while (this.parent[i] !== root) {
      const up = this.parent[i]!;
      this.parent[i] = root;
      i = up;
    }
    return root;
  }
  join(a: number, b: number): void {
    this.parent[this.find(a)] = this.find(b);
  }
}

/** Seeds on land the anchor keeps are preferred over seeds on land it is losing elsewhere. */
const STABLE_SEED_SHARE = 0.1;
/** A leftover speck of the loser must not pin the whole front. */
const MIN_GOAL_AREA_SHARE = 0.02;

export function findRegions(overlay: Overlay): Regions {
  const { cycle, cycleArea, cycleFrom, cycleTo, edgeCount } = overlay;
  const cycles = cycleArea.length;
  // Positive key: won by that faction. Negative: abandoned by that faction. 0: unchanged.
  const kind = new Int32Array(cycles);
  let anyChange = false;
  for (let c = 0; c < cycles; c++) {
    const from = cycleFrom[c]!;
    const to = cycleTo[c]!;
    if (from === to) continue;
    kind[c] = to !== NEUTRAL ? to + 1 : -(from + 1);
    anyChange = true;
  }
  const ofCycle = new Int32Array(cycles).fill(-1);
  if (!anyChange) return { list: [], ofCycle };

  const sets = new UnionFind(cycles);
  for (let e = 0; e < edgeCount; e++) {
    const left = cycle[2 * e]!;
    const right = cycle[2 * e + 1]!;
    if (kind[left] !== 0 && kind[left] === kind[right]) sets.join(left, right);
  }
  joinHoles(overlay, kind, sets);

  const list: Region[] = [];
  const indexOfRoot = new Map<number, number>();
  for (let c = 0; c < cycles; c++) {
    if (kind[c] === 0) continue;
    const root = sets.find(c);
    let index = indexOfRoot.get(root);
    if (index === undefined) {
      index = list.length;
      indexOfRoot.set(root, index);
      list.push({
        anchor: Math.abs(kind[c]!) - 1,
        retreat: kind[c]! < 0,
        edges: [],
        outline: [],
        seeds: [],
        goals: [],
        area: 0,
      });
    }
    ofCycle[c] = index;
    list[index]!.area += cycleArea[c]!;
  }
  for (let e = 0; e < edgeCount; e++) {
    const left = ofCycle[cycle[2 * e]!]!;
    const right = ofCycle[cycle[2 * e + 1]!]!;
    if (left >= 0) list[left]!.edges.push(e);
    if (right >= 0 && right !== left) list[right]!.edges.push(e);
    if (left === right) continue;
    if (left >= 0) list[left]!.outline.push(2 * e);
    if (right >= 0) list[right]!.outline.push(2 * e + 1);
  }
  for (const region of list) classifyOutline(overlay, region);
  return { list, ofCycle };
}

/** A hole's rim is a separate cycle from its face's outer rim: find the face around each hole. */
function joinHoles(overlay: Overlay, kind: Int32Array, sets: UnionFind): void {
  const { positions, edgeA, edgeB, edgeCount, cycle, cycleArea } = overlay;
  const lowest = new Map<number, number>();
  for (let h = 0; h < edgeCount * 2; h++) {
    const c = cycle[h]!;
    if (kind[c] === 0 || cycleArea[c]! > 0) continue;
    const v = h & 1 ? edgeB[h >> 1]! : edgeA[h >> 1]!;
    const best = lowest.get(c);
    if (best === undefined || positions[v]![0]! < positions[best]![0]!) lowest.set(c, v);
  }
  for (const [c, v] of lowest) {
    const x = positions[v]![0]!;
    const y = positions[v]![1]!;
    const facing = faceLeftOf(overlay, x, y);
    if (facing >= 0 && kind[cycle[facing]!] === kind[c]) sets.join(c, cycle[facing]!);
  }
}

/** The half-edge facing (x, y) on the first border met going west, or -1. */
export function faceLeftOf(overlay: Overlay, x: number, y: number, among?: number[]): number {
  const { positions, edgeA, edgeB, edgeCount } = overlay;
  const total = among ? among.length : edgeCount;
  let bestX = -Infinity;
  let best = -1;
  for (let i = 0; i < total; i++) {
    const e = among ? among[i]! : i;
    const a = positions[edgeA[e]!]!;
    const b = positions[edgeB[e]!]!;
    const ay = a[1]!;
    const by = b[1]!;
    if (ay > y === by > y) continue;
    const hit = a[0]! + ((b[0]! - a[0]!) * (y - ay)) / (by - ay);
    if (hit >= x - 1e-12 || hit <= bestX) continue;
    bestX = hit;
    // Heading south keeps the east side, where the point is, on the left.
    best = ay > by ? 2 * e : 2 * e + 1;
  }
  return best;
}

function classifyOutline(overlay: Overlay, region: Region): void {
  const { positions, edgeA, edgeB, cycle, cycleArea } = overlay;
  // A retreat is an advance played backwards, so before and after trade places.
  const before = region.retreat ? overlay.cycleTo : overlay.cycleFrom;
  const after = region.retreat ? overlay.cycleFrom : overlay.cycleTo;
  const stable: number[] = [];
  const unstable: number[] = [];
  let stableLength = 0;
  let unstableLength = 0;
  for (const h of region.outline) {
    const inner = cycle[h]!;
    const outer = cycle[h ^ 1]!;
    if (before[outer] === region.anchor) {
      const a = positions[edgeA[h >> 1]!]!;
      const b = positions[edgeB[h >> 1]!]!;
      const length = Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!);
      if (after[outer] === region.anchor) {
        stable.push(h);
        stableLength += length;
      } else {
        unstable.push(h);
        unstableLength += length;
      }
      continue;
    }
    if (region.retreat || before[outer] !== before[inner]) continue;
    // Between two pieces of neutral land there is no telling a coast from a front, unless the
    // other side is being taken as well.
    if (after[outer] === before[outer]) {
      const area = cycleArea[outer]!;
      if (before[outer] === NEUTRAL) continue;
      if (area > 0 && area < region.area * MIN_GOAL_AREA_SHARE) continue;
    }
    region.goals.push(h);
  }
  const useStable = stableLength > (stableLength + unstableLength) * STABLE_SEED_SHARE;
  region.seeds = useStable ? stable : unstable;
}
