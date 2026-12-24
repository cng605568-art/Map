import type { Position } from "geojson";
import { NEVER, sampleField, solveField, type Field, type PointSeeds } from "./field";
import type { Overlay } from "./overlay";
import { PaceMeter } from "./pacing";
import type { Region } from "./regions";

/**
 * Decides when each region is fought over. Every region is on the move from start to finish,
 * whether it borders its conqueror or is a landing of its own. The one exception is an islet next
 * to something much bigger, which falls as the front passes by on the mainland.
 */

const EARTH_KM = 6371.0088;
const RAD = Math.PI / 180;
/** Cells across the largest region of the transition. */
const RESOLUTION = 200;
/** Crossing a kilometre of water takes as long as this many on land. */
const WATER_COST = 2.5;
const HOMELAND_POINTS = 1500;
/** Shore samples for the largest region; smaller ones get fewer, in proportion. */
const SHORE_POINTS = 160;
const MIN_SHORE_POINTS = 16;
/** An islet, too small on screen for its own front to read, follows a neighbour this much larger... */
const ISLET_KM = 120;
const HOST_AREA_RATIO = 8;
/** ...and no farther away than this share of the neighbour's extent. */
const HOST_REACH = 0.6;
/** Islets this much smaller than the largest region switch at once instead of being swept. */
const SPECK_SHARE = 1 / 70;
/** Fronts solved for specks of their own, largest first; beyond that they are dust, not strokes. */
const MAX_SPECK_FRONTS = 48;
/** Latest start for an islet the front only gets to after the mainland has fallen. */
const LATEST_START = 0.82;

export interface Timeline {
  /** Arrival time 0..1 per node, or null when the region switches owner at `flipAt`. */
  field: Field | null;
  flipAt: number;
}

/** Points on the unit sphere, so distances work across the antimeridian. */
interface PointSet {
  points: Position[];
  xyz: Float64Array;
}

interface Entry {
  index: number;
  area: number;
  extent: number;
  shore: PointSet;
  /** Arrival in km of front travel at each shore point. */
  arrival: Float64Array;
  field: Field | null;
  offset: number;
  reach: number;
  root: Entry;
  /** Water crossed before the root's own front starts, km. */
  landing: number;
  /** Latitudes where the outline runs along the date line, by side. */
  dateline: { east: Span | null; west: Span | null };
  /** Set when this is the root's own land carrying on across the date line. */
  continues: boolean;
}

type Span = [south: number, north: number];

function toPointSet(points: Position[]): PointSet {
  const xyz = new Float64Array(points.length * 3);
  points.forEach((p, i) => {
    const lng = p[0]! * RAD;
    const lat = p[1]! * RAD;
    xyz[3 * i] = Math.cos(lat) * Math.cos(lng);
    xyz[3 * i + 1] = Math.cos(lat) * Math.sin(lng);
    xyz[3 * i + 2] = Math.sin(lat);
  });
  return { points, xyz };
}

/** Evenly spaced points along borders, so long straight stretches count as much as fiddly ones. */
function sampleLines(lines: [Position, Position][], limit: number): Position[] {
  let length = 0;
  for (const [a, b] of lines) length += Math.hypot(b[0]! - a[0]!, b[1]! - a[1]!);
  const spacing = length / limit;
  const points: Position[] = [];
  let due = 0;
  for (const [a, b] of lines) {
    const dx = b[0]! - a[0]!;
    const dy = b[1]! - a[1]!;
    const stretch = Math.hypot(dx, dy);
    for (; due < stretch; due += spacing) {
      const t = due / stretch;
      points.push([a[0]! + dx * t, a[1]! + dy * t]);
    }
    due -= stretch;
  }
  return points;
}

/** For each target: the smallest of `head start + cost * distance` over all sources, km. */
function nearest(
  targets: PointSet,
  sources: PointSet,
  headStart: Float64Array | null,
  cost: number,
): { values: Float64Array; gap: number } {
  const a = targets.xyz;
  const b = sources.xyz;
  const values = new Float64Array(targets.points.length).fill(Infinity);
  let closest = Infinity;
  for (let i = 0; i < values.length; i++) {
    const x = a[3 * i]!;
    const y = a[3 * i + 1]!;
    const z = a[3 * i + 2]!;
    let best = Infinity;
    for (let j = 0, k = 0; j < b.length; j += 3, k++) {
      const dx = b[j]! - x;
      const dy = b[j + 1]! - y;
      const dz = b[j + 2]! - z;
      const squared = dx * dx + dy * dy + dz * dz;
      if (squared < closest) closest = squared;
      if (headStart) {
        const value = headStart[k]! + cost * EARTH_KM * Math.sqrt(squared);
        if (value < best) best = value;
      } else if (squared < best) best = squared;
    }
    values[i] = headStart ? best : cost * EARTH_KM * Math.sqrt(best);
  }
  return { values, gap: EARTH_KM * Math.sqrt(closest) };
}

function minimum(values: Float64Array): number {
  let least = Infinity;
  for (const value of values) if (value < least) least = value;
  return least;
}

export function buildTimelines(
  overlay: Overlay,
  regions: Region[],
  /** Land the region's anchor holds at the end the front is anchored to. */
  homelandOf: (region: Region) => [Position, Position][],
): Timeline[] {
  const timelines: Timeline[] = regions.map(() => ({ field: null, flipAt: 0.5 }));
  const entries = regions.map((region, index) => measure(overlay, region, index));
  const largest = entries.reduce((most, entry) => Math.max(most, entry.extent), 0);
  for (const entry of entries) {
    const share = Math.ceil((SHORE_POINTS * entry.extent) / largest);
    const lines = outlineOf(overlay, regions[entry.index]!);
    entry.shore = toPointSet(sampleLines(lines, Math.max(MIN_SHORE_POINTS, share)));
  }
  const teams = new Map<string, Entry[]>();
  for (const entry of entries) {
    const region = regions[entry.index]!;
    const key = `${region.anchor}:${region.retreat}`;
    const team = teams.get(key);
    if (team) team.push(entry);
    else teams.set(key, [entry]);
  }

  let speckFronts = 0;
  for (const team of teams.values()) {
    const first = regions[team[0]!.index]!;
    let homeland: PointSet | null = null;
    const byLand = (entry: Entry) => regions[entry.index]!.seeds.length > 0;
    team.sort((p, q) => Number(byLand(q)) - Number(byLand(p)) || q.area - p.area);
    const settled: Entry[] = [];
    for (const entry of team) {
      let start: PointSeeds | null = null;
      if (!byLand(entry)) {
        homeland ??= toPointSet(sampleLines(homelandOf(first), HOMELAND_POINTS));
        // With the loser still around it, this is a pocket of a wider battle, not an island.
        const across = settled.filter((host) => meetAtDateline(entry, host));
        const islet = entry.extent <= ISLET_KM && regions[entry.index]!.goals.length === 0;
        entry.continues = across.length > 0;
        start = findLanding(entry, across.length > 0 ? across : islet ? settled : [], homeland);
      }
      const speck = entry.extent < largest * SPECK_SHARE;
      if (!speck || (entry.root === entry && speckFronts++ < MAX_SPECK_FRONTS)) {
        const scale = Math.min(1, Math.max(0.2, Math.sqrt(entry.extent / largest)));
        entry.field = solveField(overlay, regions[entry.index]!, RESOLUTION * scale, start);
      }
      entry.reach = entry.field?.reach ?? 0;
      entry.arrival = Float64Array.from(entry.shore.points, (p) =>
        entry.field ? entry.offset + sampleField(entry.field, p[0]!, p[1]!) : entry.offset,
      );
      if (entry.field) settled.push(entry);
    }
    for (const entry of team) {
      if (entry.root !== entry) continue;
      normalise(entry, team.filter((e) => e.root === entry), timelines);
    }
  }
  return timelines;
}

function outlineOf(overlay: Overlay, region: Region): [Position, Position][] {
  const { positions, edgeA, edgeB } = overlay;
  return region.outline.map((h) => [positions[edgeA[h >> 1]!]!, positions[edgeB[h >> 1]!]!]);
}

/** Data is cut at 180°, so one stretch of land can arrive here as two regions. */
function meetAtDateline(a: Entry, b: Entry): boolean {
  const overlap = (p: Span | null, q: Span | null) =>
    p !== null && q !== null && Math.min(p[1], q[1]) > Math.max(p[0], q[0]);
  return (
    overlap(a.dateline.east, b.dateline.west) || overlap(a.dateline.west, b.dateline.east)
  );
}

function measure(overlay: Overlay, region: Region, index: number): Entry {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const dateline: Entry["dateline"] = { east: null, west: null };
  for (const [a, b] of outlineOf(overlay, region)) {
    if (Math.min(Math.abs(a[0]!), Math.abs(b[0]!)) > 180 - 1e-5 && a[0]! * b[0]! > 0) {
      const side = a[0]! > 0 ? "east" : "west";
      const [south, north] = dateline[side] ?? [Infinity, -Infinity];
      dateline[side] = [Math.min(south, a[1]!, b[1]!), Math.max(north, a[1]!, b[1]!)];
    }
    minX = Math.min(minX, a[0]!, b[0]!);
    maxX = Math.max(maxX, a[0]!, b[0]!);
    minY = Math.min(minY, a[1]!, b[1]!);
    maxY = Math.max(maxY, a[1]!, b[1]!);
  }
  const squeeze = Math.cos(((minY + maxY) / 2) * RAD);
  const entry: Omit<Entry, "root"> = {
    index,
    area: region.area * squeeze,
    extent: Math.hypot((maxX - minX) * squeeze, maxY - minY) * RAD * EARTH_KM,
    shore: toPointSet([]),
    arrival: new Float64Array(0),
    field: null,
    offset: 0,
    reach: 0,
    landing: 0,
    dateline,
    continues: false,
  };
  const linked = entry as Entry;
  linked.root = linked;
  return linked;
}

/** Works out where and when the front comes ashore; null when it has nowhere to come from. */
function findLanding(entry: Entry, settled: Entry[], homeland: PointSet): PointSeeds | null {
  const direct =
    homeland.points.length > 0 ? nearest(entry.shore, homeland, null, 1).values : null;
  let best: Float64Array | null = null;
  let bestGap = Infinity;
  for (const host of settled) {
    const { root } = host;
    if (!entry.continues && root.area < entry.area * HOST_AREA_RATIO) continue;
    const { values, gap } = nearest(entry.shore, host.shore, host.arrival, WATER_COST);
    if ((!entry.continues && gap > root.extent * HOST_REACH) || gap >= bestGap) continue;
    if (direct) {
      for (let i = 0; i < values.length; i++) {
        const crossing = WATER_COST * (direct[i]! - root.landing);
        values[i] = Math.max(0, Math.min(values[i]!, crossing));
      }
    }
    bestGap = gap;
    best = values;
    entry.root = root;
  }
  if (best) {
    const first = minimum(best);
    entry.offset = first;
    return { points: entry.shore.points, offsets: Array.from(best, (v) => v - first) };
  }
  if (!direct) return null;
  const landing = minimum(direct);
  entry.landing = landing;
  // One beachhead, nearest to home: more would join up from both ends instead of advancing.
  return { points: [entry.shore.points[direct.indexOf(landing)]!], offsets: [0] };
}

/** Turns km of front travel into playback time, so a region and its islets finish at 1. */
function normalise(root: Entry, group: Entry[], timelines: Timeline[]): void {
  const main = group.filter((entry) => entry === root || entry.continues);
  const end = Math.max(...main.map((entry) => entry.offset + entry.reach));
  for (const entry of group) {
    const timeline = timelines[entry.index]!;
    const { field, offset, reach } = entry;
    if (!field) {
      timeline.flipAt = entry === root ? 0.5 : Math.min(0.96, offset / end);
      continue;
    }
    let from = offset / end;
    let to = (offset + reach) / end;
    if (to > 1) {
      from = Math.min(from, LATEST_START);
      to = 1;
    }
    const { value, mask } = field;
    for (let n = 0; n < value.length; n++) {
      value[n] = mask[n] ? from + ((to - from) * value[n]!) / reach : NEVER;
    }
    timeline.field = field;
  }

  // Judged without the islets: any that fall early would hide a main front that has not moved.
  const meter = new PaceMeter();
  for (const { field } of main) {
    if (field) meter.addField(field, field.inside, (n) => field.value[n]!);
  }
  const ease = meter.easing();
  if (!ease) return;
  for (const { index } of group) {
    const timeline = timelines[index]!;
    if (!timeline.field) timeline.flipAt = Math.min(0.96, ease(timeline.flipAt));
    else {
      const { value, mask } = timeline.field;
      for (let n = 0; n < value.length; n++) if (mask[n]) value[n] = ease(value[n]!);
    }
  }
}
