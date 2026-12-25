import { counterSizePx, counterWidthEm, frontOffsetEm } from "@/components/map/markers/markerMath";
import { Curve, smoothed } from "@/lib/conquest/curve";
import type { Track } from "@/lib/conquest/types";
import type { BattleStamp, TroopMarker } from "@/types/war";
import { type Grid, mercatorY } from "./grid";
import { type Axis, Layout, NUMBER_GAP } from "./markers";
import { type Frame, pixelsPerUnit, type Shot } from "./shots";
import type { War, WarSnapshot } from "./war";

/*
 * Where counters and stamps are between keyframes. They ride along with their front
 * instead of cutting corners, and turn slowly enough to stay readable.
 */

/** Samples per keyframe step. */
const SAMPLES = 8;
/** x, y, rotation and value. */
const STRIDE = 4;
/** Anything shown for fewer samples than this is left out. */
const SHORTEST = 8;
/** Steps that a counter is up before its first keyframe, and stays after its last. */
const LEAD = 0.42;
const LAG = 0.32;
/** How far around a counter its front is averaged, in squares. */
const FRONT_REACH = 9;
const FRONT_SIGMA = 3.2;
/** Smoothing over time, in samples. */
const PLACE_SIGMA = 1.6;
const TURN_SIGMA = 3.6;
/** Numbers stand no steeper than this. The limit for hand-placed ones is 60. */
const STEEPEST = 46;

export interface Staged {
  axes: readonly Axis[];
  troops: readonly TroopMarker[];
  stamps: readonly BattleStamp[];
  shot: Shot;
}

type Path = Pick<Track<unknown>, "start" | "step" | "samples">;

/** Part of something on the map, in ems of a counter from its middle. */
interface Disc {
  x: number;
  y: number;
  r: number;
}

/** Where a number looks for the enemy around each of its letters, in ems. */
const CLEARANCE = [
  [0.55, 0],
  [-0.55, 0],
  [0, 0.7],
  [0, -0.7],
] as const;
/** Things further away than this many ems cannot touch. */
const NEARBY = 14;

interface FrontSpot {
  x: number;
  y: number;
  /** Unit vector from the land of `a` to that of `b`. */
  nx: number;
  ny: number;
}

export class TrackMaker {
  private readonly tickAt: Curve;
  private readonly zoomAt: Curve;
  private readonly xAt: Curve;
  private readonly yAt: Curve;
  private readonly last: number;
  private readonly seams = new Map<string, Float64Array>();

  constructor(
    private readonly grid: Grid,
    private readonly war: War,
    ticks: readonly number[],
    private readonly stages: readonly Staged[],
    private readonly frame: Frame,
    private readonly hudRows: number,
  ) {
    this.tickAt = new Curve(ticks);
    this.zoomAt = new Curve(stages.map(({ shot }) => shot.zoom));
    this.xAt = new Curve(stages.map(({ shot }) => shot.x));
    this.yAt = new Curve(stages.map(({ shot }) => shot.y));
    this.last = stages.length - 1;
  }

  /* ----------------------------- counters ----------------------------- */

  troops(): Track<TroopMarker>[] {
    const axes = new Map<string, { a: number; b: number; stops: Map<number, Axis> }>();
    this.stages.forEach((stage, k) => {
      for (const axis of stage.axes) {
        const known = axes.get(axis.id) ?? { a: axis.a, b: axis.b, stops: new Map() };
        known.stops.set(k, axis);
        axes.set(axis.id, known);
      }
    });
    const riding = [...axes].flatMap(([id, { a, b, stops }]) => {
      const ride = this.rideFront(a, b, stops);
      return [a, b].flatMap((side) =>
        this.counters(`${id}-${side}`, side, side === a ? -1 : 1, ride),
      );
    });
    return this.keepApart([...riding, ...this.armies([...axes.keys()])]);
  }

  /** Takes out whatever would run into another number on its way. The longest stay. */
  private keepApart(tracks: Track<TroopMarker>[]): Track<TroopMarker>[] {
    const placed: Path[] = [];
    return [...tracks]
      .sort((p, q) => lasts(q) - lasts(p))
      .flatMap((track) => {
        const isClear = Array.from({ length: track.samples.length / STRIDE }, (_, i) => {
          const at = track.start + i * track.step;
          const here = track.samples.subarray(i * STRIDE, (i + 1) * STRIDE);
          const perEm = 1 / this.emAt(at);
          const own = counterDiscs(here);
          return placed.every((other) => {
            const there = sampleAt(other, at);
            if (!there) return true;
            const dx = (there[0]! - here[0]!) * perEm;
            const dy = (there[1]! - here[1]!) * perEm;
            if (Math.hypot(dx, dy) > NEARBY) return true;
            return counterDiscs(there).every((b) =>
              own.every((a) => Math.hypot(dx + b.x - a.x, dy + b.y - a.y) > a.r + b.r),
            );
          });
        });
        // A little early and a little late, so that it is gone by the time they would touch.
        const isShown = isClear.map((_, i) =>
          isClear.slice(Math.max(0, i - 1), i + 2).every(Boolean),
        );
        const parts = this.cut(track, isShown, "~");
        placed.push(...parts);
        return parts;
      });
  }

  /** An em of a counter in units of the world. */
  private emAt(at: number): number {
    const zoom = this.zoomAt.at(at);
    return counterSizePx(this.frame.width, this.frame.height, zoom) / pixelsPerUnit(zoom);
  }

  /** Whole armies at their capitals, before anybody has met the enemy. */
  private armies(axes: readonly string[]): Track<TroopMarker>[] {
    const isRiding = (id: string) => axes.some((axis) => id.startsWith(`${axis}-`));
    const ids = new Set(this.stages.flatMap(({ troops }) => troops.map((troop) => troop.id)));
    return [...ids]
      .filter((id) => !isRiding(id))
      .flatMap((id) =>
        this.runs((stage) => stage.troops.find((troop) => troop.id === id)).map(
          ({ from, items }) => {
            const values = new Curve(items.map((item) => item.value));
            const [lng, lat] = items[0]!.position;
            const start = Math.max(0, from - LEAD);
            const end = Math.min(this.last, from + items.length - 1 + LAG);
            const count = Math.max(2, Math.round((end - start) * SAMPLES) + 1);
            const step = (end - start) / (count - 1);
            const samples = new Float64Array(count * STRIDE);
            for (let i = 0; i < count; i += 1) {
              const value = values.at(start + i * step - from);
              samples.set([this.grid.worldX(lng), mercatorY(lat), 0, value], i * STRIDE);
            }
            return { marker: items[0]!, start, step, samples: this.toWorld(samples) };
          },
        ),
      );
  }

  private counters(id: string, side: number, sign: 1 | -1, ride: Ride): Track<TroopMarker>[] {
    return this.runs((stage) => stage.troops.find((troop) => troop.id === id)).flatMap(
      ({ from, items }) => {
        const values = new Curve(items.map((item) => item.value));
        const start = Math.max(0, from - LEAD);
        const end = Math.min(this.last, from + items.length - 1 + LAG);
        const count = Math.max(2, Math.round((end - start) * SAMPLES) + 1);
        const step = (end - start) / (count - 1);
        const samples = new Float64Array(count * STRIDE);
        const isShown: boolean[] = [];
        for (let i = 0; i < count; i += 1) {
          const at = start + i * step;
          const spot = ride(at);
          if (!spot) {
            isShown.push(false);
            continue;
          }
          const value = Math.max(1, values.at(at - from));
          const distance = this.offset(value, spot, at) * sign;
          const x = spot.x + spot.nx * distance;
          const y = spot.y + spot.ny * distance;
          samples.set([x, y, spot.turn, value], i * STRIDE);
          // On its own ground, and not behind the panels.
          const discs = counterDiscs([x, y, spot.turn, value]);
          isShown.push(this.isOwnGround(x, y, at, side, discs) && this.isInView(x, y, at, discs));
        }
        return this.cut(
          { marker: items[0]!, start, step, samples: this.toWorld(samples) },
          isShown,
        );
      },
    );
  }

  /**
   * The parts of a track that are worth showing. A moment's doubt makes no number blink,
   * and nothing turns up only to vanish again.
   */
  private cut<M extends { id: string }>(
    track: Track<M>,
    isShown: readonly boolean[],
    /** What sets the ids of the parts apart, in case parts are cut again. */
    mark = ".",
  ): Track<M>[] {
    const { marker, start, step, samples } = track;
    const steady = smoothed(Float64Array.from(isShown, Number), 1.6);
    const parts: Track<M>[] = [];
    let first = -1;
    for (let i = 0; i <= steady.length; i += 1) {
      const isOn = i < steady.length && steady[i]! > 0.5;
      if (isOn && first === -1) first = i;
      if (isOn || first === -1) continue;
      const isWhole = first === 0 && i === steady.length;
      if (isWhole || i - first >= SHORTEST) {
        parts.push({
          marker:
            parts.length === 0 ? marker : { ...marker, id: `${marker.id}${mark}${parts.length}` },
          start: start + first * step,
          step,
          samples: samples.slice(first * STRIDE, i * STRIDE),
        });
      }
      first = -1;
    }
    return parts.filter((part) => part.samples.length >= 2 * STRIDE);
  }

  /** Whether nothing of a marker is over the edge or behind the panels. */
  private isInView(x: number, y: number, at: number, discs: readonly Disc[]): boolean {
    const shot = { x: this.xAt.at(at), y: this.yAt.at(at), zoom: this.zoomAt.at(at) };
    const layout = new Layout(shot, this.frame, this.hudRows);
    const { em } = layout;
    const [px, py] = layout.at(x, y);
    return layout.shows(
      discs.map(({ x: dx, y: dy, r }) => ({ x: px + dx * em, y: py + dy * em, r: r * em })),
    );
  }

  /** Distance of a counter from its front, in units of the world. */
  private offset(value: number, { nx, ny, turn }: RideSpot, at: number): number {
    return frontOffsetEm(value, turn, [nx, ny], NUMBER_GAP) * this.emAt(at);
  }

  /** Whether a number stands on land of its side, clear of the front and its units. */
  private isOwnGround(
    x: number,
    y: number,
    at: number,
    side: number,
    discs: readonly Disc[],
  ): boolean {
    if (this.holder(x, y, at) !== side) return false;
    const em = this.emAt(at);
    return discs.every((disc) =>
      CLEARANCE.every(([dx, dy]) => {
        const holder = this.holder(x + (disc.x + dx) * em, y + (disc.y + dy) * em, at);
        // The sea is as good as its own land.
        return holder === side || holder === -1;
      }),
    );
  }

  private holder(x: number, y: number, at: number): number {
    const cell = this.grid.cellAt(x, y);
    return cell === -1 ? -1 : this.snapshotAt(at).owner[cell]!;
  }

  /* ------------------------------ stamps ------------------------------ */

  stamps(): Track<BattleStamp>[] {
    const ids = new Set(this.stages.flatMap((stage) => stage.stamps.map((stamp) => stamp.id)));
    return [...ids].flatMap((id) =>
      this.runs((stage) => stage.stamps.find((stamp) => stamp.id === id)).flatMap(
        ({ from, items }) => {
          const places = items.map(({ position }) => {
            const [lng, lat] = position;
            return { x: this.grid.worldX(lng), y: mercatorY(lat) };
          });
          const xs = new Curve(places.map(({ x }) => x));
          const ys = new Curve(places.map(({ y }) => y));
          const scales = new Curve(items.map(({ scale }) => scale));
          const marker = items[0]!;
          const order = this.stages[from]!.stamps.findIndex((stamp) => stamp.id === id);
          // One after another, not all on the same beat.
          const start = Math.max(0, from - 0.5 + 0.12 * (order % 4));
          const end = Math.min(this.last, from + items.length - 1 + 0.35);
          const count = Math.max(2, Math.round((end - start) * SAMPLES) + 1);
          const step = (end - start) / (count - 1);
          const samples = new Float64Array(count * STRIDE);
          const isShown: boolean[] = [];
          for (let i = 0; i < count; i += 1) {
            const at = start + i * step;
            const [x, y] = [xs.at(at - from), ys.at(at - from)];
            samples.set([x, y, 0, scales.at(at - from)], i * STRIDE);
            isShown.push(this.isInView(x, y, at, [{ x: 0, y: 0, r: 0.7 }]));
          }
          return this.cut({ marker, start, step, samples: this.toWorld(samples) }, isShown);
        },
      ),
    );
  }

  /** Stretches of keyframes in a row that show the same marker. */
  private runs<M>(find: (stage: Staged) => M | undefined): { from: number; items: M[] }[] {
    const runs: { from: number; items: M[] }[] = [];
    let open: { from: number; items: M[] } | null = null;
    this.stages.forEach((stage, k) => {
      const item = find(stage);
      if (!item) open = null;
      else if (open) open.items.push(item);
      else runs.push((open = { from: k, items: [item] }));
    });
    return runs;
  }

  /** x across the world instead of from the emptiest meridian. */
  private toWorld(samples: Float64Array<ArrayBuffer>): Float64Array<ArrayBuffer> {
    const shift = this.grid.west / 360 + 0.5;
    for (let i = 0; i < samples.length; i += STRIDE) samples[i]! += shift;
    return samples;
  }

  /* ------------------------------ fronts ------------------------------ */

  /** Follows the front between two sides near where the counters stand at each keyframe. */
  private rideFront(a: number, b: number, stops: ReadonlyMap<number, Axis>): Ride {
    const known = [...stops.keys()].sort((p, q) => p - q);
    const from = known[0]!;
    const to = known[known.length - 1]!;
    // A keyframe without the counters in between is bridged.
    const stopAt = (k: number): Axis => {
      const before = known.filter((i) => i <= k).pop() ?? from;
      return stops.get(before)!;
    };
    const all = Array.from({ length: to - from + 1 }, (_, i) => stopAt(from + i));
    const xs = new Curve(all.map(({ x }) => x));
    const ys = new Curve(all.map(({ y }) => y));
    const start = Math.max(0, from - LEAD);
    const end = Math.min(this.last, to + LAG);
    const count = Math.max(2, Math.round((end - start) * SAMPLES) + 1);
    const step = (end - start) / (count - 1);

    const spots = Array.from({ length: count }, (_, i): FrontSpot | null => {
      const at = start + i * step;
      return this.seamNear(a, b, xs.at(at - from), ys.at(at - from), at);
    });
    fillGaps(spots);
    if (!spots[0]) return () => null;
    const x = smoothed(
      Float64Array.from(spots, (spot) => spot!.x),
      PLACE_SIGMA,
    );
    const y = smoothed(
      Float64Array.from(spots, (spot) => spot!.y),
      PLACE_SIGMA,
    );
    const nx = smoothed(
      Float64Array.from(spots, (spot) => spot!.nx),
      TURN_SIGMA,
    );
    const ny = smoothed(
      Float64Array.from(spots, (spot) => spot!.ny),
      TURN_SIGMA,
    );
    const turn = smoothed(readingAngles(nx, ny), TURN_SIGMA);
    return (at) => {
      const p = Math.min(count - 1, Math.max(0, (at - start) / step));
      const i = Math.min(count - 2, Math.floor(p));
      const t = p - i;
      const mix = (values: Float64Array) => values[i]! + (values[i + 1]! - values[i]!) * t;
      const length = Math.hypot(mix(nx), mix(ny)) || 1;
      return { x: mix(x), y: mix(y), nx: mix(nx) / length, ny: mix(ny) / length, turn: mix(turn) };
    };
  }

  private snapshotAt(at: number): WarSnapshot {
    return this.war.snapshots[this.snapshotIndex(at)]!;
  }

  private snapshotIndex(at: number): number {
    const tick = this.tickAt.at(at);
    const { snapshots } = this.war;
    let low = 0;
    let high = snapshots.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (snapshots[middle]!.tick <= tick) low = middle;
      else high = middle - 1;
    }
    return low;
  }

  /** Every seam between two sides as x, y and the direction from `a` to `b`. */
  private seam(index: number, a: number, b: number): Float64Array {
    const key = `${index}/${a}/${b}`;
    let seam = this.seams.get(key);
    if (seam) return seam;
    const { grid } = this;
    const { owner } = this.war.snapshots[index]!;
    const found: number[] = [];
    for (let c = 0; c < grid.count; c += 1) {
      if (owner[c] !== a && owner[c] !== b) continue;
      for (const n of [0, 2]) {
        const other = grid.neighbours[c * 8 + n]!;
        if (other === -1 || owner[other] === owner[c]) continue;
        if (owner[other] !== a && owner[other] !== b) continue;
        const sign = owner[c] === a ? 1 : -1;
        found.push(
          (grid.centreX(c) + grid.centreX(other)) / 2,
          (grid.centreY(c) + grid.centreY(other)) / 2,
          n === 0 ? sign : 0,
          n === 2 ? sign : 0,
        );
      }
    }
    seam = Float64Array.from(found);
    this.seams.set(key, seam);
    return seam;
  }

  private seamNear(a: number, b: number, x: number, y: number, at: number): FrontSpot | null {
    const seam = this.seam(this.snapshotIndex(at), a, b);
    const { cell } = this.grid;
    // Towards whatever is closest first, then the average around that.
    let nearest = -1;
    let least = (FRONT_REACH * 2 * cell) ** 2;
    for (let i = 0; i < seam.length; i += 4) {
      const distance = (seam[i]! - x) ** 2 + (seam[i + 1]! - y) ** 2;
      if (distance >= least) continue;
      least = distance;
      nearest = i;
    }
    if (nearest === -1) return null;
    const cx = seam[nearest]!;
    const cy = seam[nearest + 1]!;
    const spot: FrontSpot = { x: 0, y: 0, nx: 0, ny: 0 };
    let sum = 0;
    for (let i = 0; i < seam.length; i += 4) {
      const apart = ((seam[i]! - cx) ** 2 + (seam[i + 1]! - cy) ** 2) / cell ** 2;
      if (apart > FRONT_REACH ** 2) continue;
      const weight = Math.exp(-apart / (2 * FRONT_SIGMA ** 2));
      sum += weight;
      spot.x += seam[i]! * weight;
      spot.y += seam[i + 1]! * weight;
      spot.nx += seam[i + 2]! * weight;
      spot.ny += seam[i + 3]! * weight;
    }
    const length = Math.hypot(spot.nx, spot.ny);
    // The rim of a small pocket points every way at once.
    if (length < sum * 0.12) return null;
    return { x: spot.x / sum, y: spot.y / sum, nx: spot.nx / length, ny: spot.ny / length };
  }
}

interface RideSpot extends FrontSpot {
  /** Degrees, for text along the front. */
  turn: number;
}

type Ride = (at: number) => RideSpot | null;

/** Steps that a track goes on for. */
function lasts({ step, samples }: Path): number {
  return step * (samples.length / STRIDE - 1);
}

/** x, y, rotation and value at a moment between two samples, or null when there is nothing. */
function sampleAt({ start, step, samples }: Path, at: number): number[] | null {
  const count = samples.length / STRIDE;
  const p = (at - start) / step;
  if (p < 0 || p > count - 1) return null;
  const i = Math.min(count - 2, Math.floor(p));
  return Array.from({ length: STRIDE }, (_, k) => {
    const a = samples[i * STRIDE + k]!;
    return a + (samples[(i + 1) * STRIDE + k]! - a) * (p - i);
  });
}

/** A number, along the way it is written. */
function counterDiscs(sample: ArrayLike<number>): Disc[] {
  const r = 0.5;
  const half = counterWidthEm(sample[3]!) / 2 - r * 0.7;
  const angle = (sample[2]! * Math.PI) / 180;
  return [-1, -0.5, 0, 0.5, 1].map((share) => ({
    x: Math.cos(angle) * half * share,
    y: Math.sin(angle) * half * share,
    r,
  }));
}

function fillGaps(spots: (FrontSpot | null)[]): void {
  let known = spots.findIndex((spot) => spot !== null);
  if (known === -1) return;
  for (let i = 0; i < known; i += 1) spots[i] = spots[known]!;
  for (let i = known + 1; i < spots.length; i += 1) {
    if (!spots[i]) continue;
    const a = spots[known]!;
    const b = spots[i]!;
    for (let j = known + 1; j < i; j += 1) {
      const t = (j - known) / (i - known);
      spots[j] = {
        x: a.x + (b.x - a.x) * t,
        y: a.y + (b.y - a.y) * t,
        nx: a.nx + (b.nx - a.nx) * t,
        ny: a.ny + (b.ny - a.ny) * t,
      };
    }
    known = i;
  }
  for (let i = known + 1; i < spots.length; i += 1) spots[i] = spots[known]!;
}

/**
 * Angles for text along a front, given which way it faces. A front that swings past the
 * vertical would turn its numbers right round; they wait at the limit until the other
 * way up is clearly the better one.
 */
function readingAngles(nx: Float64Array, ny: Float64Array): Float64Array {
  const angles = new Float64Array(nx.length);
  let previous: number | null = null;
  for (let i = 0; i < nx.length; i += 1) {
    let angle = (Math.atan2(nx[i]!, -ny[i]!) * 180) / Math.PI;
    while (angle > 90) angle -= 180;
    while (angle <= -90) angle += 180;
    if (previous !== null) {
      const other = angle > 0 ? angle - 180 : angle + 180;
      if (Math.abs(other - previous) < Math.abs(angle - previous) && Math.abs(other) < 118)
        angle = other;
    }
    previous = angle;
    angles[i] = Math.min(STEEPEST, Math.max(-STEEPEST, angle));
  }
  return angles;
}
