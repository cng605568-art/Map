import type { Position } from "geojson";
import type { AdvanceFilm } from "@/lib/conquest/types";
import type { Territory, TerritoryMap } from "@/types/war";
import { ownerBehind, RegionCutter, type Cut, type RegionCut } from "./morph/cut";
import { filmTransition } from "./morph/film";
import { buildOverlay, VertexPool, type Overlay, type OverlayLayer } from "./morph/overlay";
import { findRegions, type Region, type Regions } from "./morph/regions";
import { RingBuilder } from "./morph/rings";
import { buildTimelines, type Timeline } from "./morph/timeline";

export interface Transition {
  states: TerritoryMap[];
  /** The same as a film, for drawing every moment in between. Null when nothing moves. */
  film: AdvanceFilm | null;
}

/** Just the states of `animateTransition`. */
export function computeTransition(
  from: TerritoryMap,
  to: TerritoryMap,
  steps: number,
): TerritoryMap[] {
  return animateTransition(from, to, steps).states;
}

/**
 * In-between territory states for time-lapse playback: `steps` states, exclusive of both ends,
 * with state k at t = (k + 1) / (steps + 1).
 *
 * Land that changes hands is conquered progressively by a front that sweeps from the conqueror's
 * border to the new one. States never overlap, share exact vertices along every border, and hand
 * back the very same object for factions that do not change. Never throws.
 */
export function animateTransition(
  from: TerritoryMap,
  to: TerritoryMap,
  steps: number,
): Transition {
  const count = Number.isFinite(steps) ? Math.max(0, Math.floor(steps)) : 0;
  if (count === 0) return { states: [], film: null };
  const ids = [...new Set([...Object.keys(from), ...Object.keys(to)])];
  try {
    const still: TerritoryMap = {};
    const moving: string[] = [];
    for (const id of ids) {
      const before = held(from[id]);
      const after = held(to[id]);
      if (before === after || (before && after && sameLand(before, after))) {
        still[id] = from[id] ?? null;
      } else moving.push(id);
    }
    if (moving.length === 0) {
      return { states: Array.from({ length: count }, () => still), film: null };
    }
    return advance(from, to, count, still, moving);
  } catch {
    // Malformed input: cut halfway rather than break playback.
    const states = Array.from({ length: count }, (_, k) => {
      const source = (k + 1) / (count + 1) < 0.5 ? from : to;
      return Object.fromEntries(ids.map((id) => [id, source[id] ?? null]));
    });
    return { states, film: null };
  }
}

/** Treats a missing, null or empty territory alike. */
function held(territory: Territory | undefined): Territory {
  return territory && territory.coordinates.length > 0 ? territory : null;
}

function sameLand(a: NonNullable<Territory>, b: NonNullable<Territory>): boolean {
  return (
    a.coordinates.length === b.coordinates.length &&
    a.coordinates.every((polygon, i) => samePolygon(polygon, b.coordinates[i]!))
  );
}

function samePolygon(a: Position[][], b: Position[][]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let r = 0; r < a.length; r++) {
    const p = a[r]!;
    const q = b[r]!;
    if (p === q) continue;
    if (p.length !== q.length) return false;
    for (let i = 0; i < p.length; i++) {
      if (p[i]![0] !== q[i]![0] || p[i]![1] !== q[i]![1]) return false;
    }
  }
  return true;
}

interface Split {
  /** Polygons that are identical before and after and touch nothing that moves. */
  untouched: Position[][][];
  before: Position[][][];
  after: Position[][][];
}

/** Sets aside the polygons a transition cannot affect, such as far-off islands. */
function splitPolygons(before: Position[][][], after: Position[][][]): Split {
  const candidates = new Map<string, number[]>();
  const keyOf = (polygon: Position[][]) => {
    const ring = polygon[0] ?? [];
    return `${polygon.length}:${ring.length}:${ring[0]?.[0]}:${ring[0]?.[1]}`;
  };
  after.forEach((polygon, i) => {
    const key = keyOf(polygon);
    const list = candidates.get(key);
    if (list) list.push(i);
    else candidates.set(key, [i]);
  });
  const twin = new Array<number>(before.length).fill(-1);
  const matched = new Uint8Array(after.length);
  before.forEach((polygon, i) => {
    const match = candidates
      .get(keyOf(polygon))
      ?.find((j) => !matched[j] && samePolygon(polygon, after[j]!));
    if (match === undefined) return;
    twin[i] = match;
    matched[match] = 1;
  });

  const split: Split = {
    untouched: [],
    before: before.filter((_, i) => twin[i] === -1),
    after: after.filter((_, j) => !matched[j]),
  };
  const pool = new VertexPool();
  const occupy = (polygon: Position[][]) => {
    for (const ring of polygon) for (const p of ring) pool.add(p[0]!, p[1]!, p);
  };
  split.before.forEach(occupy);
  split.after.forEach(occupy);
  // Land glued to something that moves has to take part, or the seam between them would show.
  let waiting = before.filter((_, i) => twin[i] !== -1);
  for (let grew = true; grew && waiting.length > 0; ) {
    grew = false;
    const rest: Position[][][] = [];
    for (const polygon of waiting) {
      if (polygon.some((ring) => ring.some((p) => pool.has(p[0]!, p[1]!)))) {
        split.before.push(polygon);
        split.after.push(polygon);
        occupy(polygon);
        grew = true;
      } else rest.push(polygon);
    }
    waiting = rest;
  }
  split.untouched = waiting;
  return split;
}

function advance(
  from: TerritoryMap,
  to: TerritoryMap,
  count: number,
  still: TerritoryMap,
  moving: string[],
): Transition {
  const layers: OverlayLayer[] = [];
  const splits = moving.map((id, faction) => {
    const split = splitPolygons(
      held(from[id])?.coordinates ?? [],
      held(to[id])?.coordinates ?? [],
    );
    layers.push({ faction, state: 0, polygons: split.before });
    layers.push({ faction, state: 1, polygons: split.after });
    return split;
  });
  // Earlier layers win when points are snapped together, so existing borders stay put.
  layers.sort((p, q) => p.state - q.state);

  const overlay = buildOverlay(layers, moving.length);
  const regions = findRegions(overlay);
  const timelines = buildTimelines(overlay, regions.list, (region) => {
    const land = held((region.retreat ? to : from)[moving[region.anchor]!]);
    return land ? borderLines(land) : [];
  });
  const cuts = regions.list.map((region, index) =>
    cutRegion(overlay, regions, region, index, timelines[index]!, count),
  );

  const changed = new Set<number>();
  for (let c = 0; c < regions.ofCycle.length; c++) {
    if (regions.ofCycle[c] === -1) continue;
    changed.add(overlay.cycleFrom[c]!);
    changed.add(overlay.cycleTo[c]!);
  }
  const composer = new Composer(overlay, regions, cuts, moving.length);
  const states = Array.from({ length: count }, (_, k) => {
    const state = { ...still };
    const pieces = composer.compose(k);
    moving.forEach((id, faction) => {
      if (!changed.has(faction)) {
        // Same land drawn differently, for instance from another starting vertex.
        state[id] = from[id] ?? null;
        return;
      }
      const coordinates = [...splits[faction]!.untouched, ...pieces[faction]!];
      state[id] = coordinates.length > 0 ? { type: "MultiPolygon", coordinates } : null;
    });
    return state;
  });
  const untouched = splits.map((split) => split.untouched);
  return { states, film: tryFilm(overlay, regions, timelines, moving, untouched, still) };
}

/** Borders too broken for a film still have their states. */
function tryFilm(...args: Parameters<typeof filmTransition>): AdvanceFilm | null {
  try {
    return filmTransition(...args);
  } catch {
    return null;
  }
}

function borderLines(territory: NonNullable<Territory>): [Position, Position][] {
  const lines: [Position, Position][] = [];
  for (const polygon of territory.coordinates) {
    for (const ring of polygon) {
      for (let i = 0; i + 1 < ring.length; i++) lines.push([ring[i]!, ring[i + 1]!]);
    }
  }
  return lines;
}

/** Per step: the region divided along its front, or simply whether its anchor holds all of it. */
type RegionState = RegionCut | boolean;

function cutRegion(
  overlay: Overlay,
  regions: Regions,
  region: Region,
  index: number,
  timeline: Timeline,
  count: number,
): RegionState[] {
  const levels = Array.from({ length: count }, (_, k) => {
    const t = (k + 1) / (count + 1);
    return region.retreat ? 1 - t : t;
  });
  if (timeline.field) {
    try {
      const cutter = new RegionCutter(overlay, regions, index, timeline.field);
      return levels.map((level) => cutWithRetry(cutter, level));
    } catch {
      return levels.map((level) => level >= 0.5);
    }
  }
  return levels.map((level) => level >= timeline.flipAt);
}

/** A front passing exactly through a border vertex is ambiguous; a hair earlier it is not. */
function cutWithRetry(cutter: RegionCutter, level: number): RegionCut {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      return cutter.cut(level - attempt * 3.7e-5);
    } catch {
      continue;
    }
  }
  throw new Error("front could not be cut");
}

/** Reads each faction's borders off the overlay at a given step. */
class Composer {
  private readonly fixedTails: number[][];
  private readonly fixedTips: number[][];
  private readonly builders: RingBuilder[];
  /** Edges with changing land on at least one side, with their index inside each region. */
  private readonly live: { edge: number; left: number; right: number; atLeft: number; atRight: number }[] = [];

  constructor(
    private readonly overlay: Overlay,
    private readonly regions: Regions,
    private readonly states: RegionState[][],
    private readonly factions: number,
  ) {
    this.fixedTails = Array.from({ length: factions }, () => []);
    this.fixedTips = Array.from({ length: factions }, () => []);
    this.builders = Array.from({ length: factions }, () => new RingBuilder());
    const { cycle, cycleFrom, edgeA, edgeB, edgeCount } = overlay;
    const seen = new Int32Array(regions.list.length);
    for (let edge = 0; edge < edgeCount; edge++) {
      const left = regions.ofCycle[cycle[2 * edge]!]!;
      const right = regions.ofCycle[cycle[2 * edge + 1]!]!;
      if (left < 0 && right < 0) {
        const ownerLeft = cycleFrom[cycle[2 * edge]!]!;
        const ownerRight = cycleFrom[cycle[2 * edge + 1]!]!;
        if (ownerLeft === ownerRight) continue;
        this.emit(this.fixedTails, this.fixedTips, ownerLeft, edgeA[edge]!, edgeB[edge]!);
        this.emit(this.fixedTails, this.fixedTips, ownerRight, edgeB[edge]!, edgeA[edge]!);
        continue;
      }
      // Regions list their edges in ascending order, so a running count recovers the index.
      const atLeft = left >= 0 ? seen[left]!++ : -1;
      const atRight = right < 0 ? -1 : right === left ? atLeft : seen[right]!++;
      this.live.push({ edge, left, right, atLeft, atRight });
    }
  }

  private emit(tails: number[][], tips: number[][], owner: number, a: number, b: number): void {
    if (owner < 0) return;
    tails[owner]!.push(a);
    tips[owner]!.push(b);
  }

  compose(step: number): Position[][][][] {
    const { overlay, regions, states } = this;
    const { cycle, cycleFrom, edgeA, edgeB, positions } = overlay;
    const extra: Position[] = [];
    const base = states.map((perStep) => {
      const state = perStep[step]!;
      const offset = positions.length + extra.length;
      if (typeof state !== "boolean") for (const p of state.points) extra.push(p);
      return offset;
    });
    const tails = this.fixedTails.map((list) => list.slice());
    const tips = this.fixedTips.map((list) => list.slice());

    const ownerOf = (region: number, face: number, isHeld: boolean) =>
      region < 0
        ? cycleFrom[face]!
        : ownerBehind(overlay, regions.list[region]!, face, isHeld);
    const startsHeld = (region: number, at: number) => {
      if (region < 0) return false;
      const state = states[region]![step]!;
      return typeof state === "boolean" ? state : state.heldAtStart[at] === 1;
    };
    const cutsOf = (region: number, at: number): Cut[] => {
      if (region < 0) return NO_CUTS;
      const state = states[region]![step]!;
      return typeof state === "boolean" ? NO_CUTS : (state.cuts.get(at) ?? NO_CUTS);
    };

    for (const { edge, left, right, atLeft, atRight } of this.live) {
      const faceLeft = cycle[2 * edge]!;
      const faceRight = cycle[2 * edge + 1]!;
      let heldLeft = startsHeld(left, atLeft);
      let heldRight = startsHeld(right, atRight);
      const cutsLeft = cutsOf(left, atLeft);
      const cutsRight = cutsOf(right, atRight);
      let i = 0;
      let j = 0;
      let previous = edgeA[edge]!;
      for (;;) {
        const nextLeft = cutsLeft[i]?.along ?? Infinity;
        const nextRight = cutsRight[j]?.along ?? Infinity;
        const last = nextLeft === Infinity && nextRight === Infinity;
        const useLeft = nextLeft <= nextRight;
        const node = last
          ? edgeB[edge]!
          : useLeft
            ? base[left]! + cutsLeft[i]!.point
            : base[right]! + cutsRight[j]!.point;
        const ownerLeft = ownerOf(left, faceLeft, heldLeft);
        const ownerRight = ownerOf(right, faceRight, heldRight);
        if (ownerLeft !== ownerRight) {
          this.emit(tails, tips, ownerLeft, previous, node);
          this.emit(tails, tips, ownerRight, node, previous);
        }
        if (last) break;
        previous = node;
        if (left === right) {
          // One front crossing a border inside its own region: both sides change together.
          heldLeft = !heldLeft;
          heldRight = !heldRight;
          i++;
          j++;
        } else if (useLeft) {
          heldLeft = !heldLeft;
          i++;
        } else {
          heldRight = !heldRight;
          j++;
        }
      }
    }

    states.forEach((perStep, index) => {
      const state = perStep[step]!;
      if (typeof state === "boolean") return;
      for (const { path, cycle: face } of state.fronts) {
        const heldBy = ownerOf(index, face, true);
        const facing = ownerOf(index, face, false);
        for (let k = 0; k + 1 < path.length; k++) {
          const a = base[index]! + path[k]!;
          const b = base[index]! + path[k + 1]!;
          this.emit(tails, tips, heldBy, a, b);
          this.emit(tails, tips, facing, b, a);
        }
      }
    });

    const nodes = { base: positions, extra };
    return Array.from({ length: this.factions }, (_, faction) =>
      this.builders[faction]!.build(tails[faction]!, tips[faction]!, nodes),
    );
  }
}

const NO_CUTS: Cut[] = [];
