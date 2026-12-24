import { counterSizePx, frontOffsetEm } from "@/components/map/markers/markerMath";
import { Curve } from "@/lib/conquest/curve";
import type { Track } from "@/lib/conquest/types";
import type { BattleStamp, StampKind, TroopMarker } from "@/types/war";
import { type Grid, mercatorY } from "./grid";
import { type Axis, Layout } from "./markers";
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
/** Stamps that belong to a front, as opposed to a place or a voyage. */
const ON_THE_FRONT: ReadonlySet<StampKind> = new Set(["tank", "clash", "artillery", "infantry"]);

export interface Staged {
  axes: readonly Axis[];
  troops: readonly TroopMarker[];
  stamps: readonly BattleStamp[];
  shot: Shot;
}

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
    return [...riding, ...this.armies([...axes.keys()])];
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
          isShown.push(this.holder(x, y, at) === side && this.isInView(x, y, at, 1.7));
        }
        return this.cut({ marker: items[0]!, start, step, samples }, isShown);
      },
    );
  }

  /**
   * The parts of a track that are worth showing. A moment's doubt makes no number blink,
   * and nothing turns up only to vanish again.
   */
  private cut<M extends { id: string }>(track: Track<M>, isShown: readonly boolean[]): Track<M>[] {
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
          marker: parts.length === 0 ? marker : { ...marker, id: `${marker.id}.${parts.length}` },
          start: start + first * step,
          step,
          samples: this.toWorld(samples.slice(first * STRIDE, i * STRIDE)),
        });
      }
      first = -1;
    }
    return parts.filter((part) => part.samples.length >= 2 * STRIDE);
  }

  /** `width` is half of what has to fit, in ems of a counter. */
  private isInView(x: number, y: number, at: number, width: number): boolean {
    const shot = { x: this.xAt.at(at), y: this.yAt.at(at), zoom: this.zoomAt.at(at) };
    const layout = new Layout(shot, this.frame, this.hudRows);
    const [px, py] = layout.at(x, y);
    const half = layout.em * width;
    // Both ends count, and a little height, or panels would cut into it.
    return [-half, 0, half].every((aside) =>
      [-0.6, 0.6].every((up) => layout.isVisible(px + aside, py + up * layout.em, 6)),
    );
  }

  /** Distance of a counter from its front, in units of the world. */
  private offset(value: number, { nx, ny, turn }: RideSpot, at: number): number {
    const zoom = this.zoomAt.at(at);
    const em = counterSizePx(this.frame.width, this.frame.height, zoom);
    return (frontOffsetEm(value, turn, [nx, ny]) * em) / pixelsPerUnit(zoom);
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
          const path = Array.from({ length: count }, (_, i) => {
            const at = start + i * step - from;
            return { x: xs.at(at), y: ys.at(at) };
          });
          const rides = ON_THE_FRONT.has(marker.kind);
          const along = (axis: "x" | "y") =>
            smoothed(
              Float64Array.from(path, (point, i) => {
                const spot = rides ? this.nearestSeam(point.x, point.y, start + i * step) : null;
                return (spot ?? point)[axis];
              }),
              PLACE_SIGMA,
            );
          const [x, y] = [along("x"), along("y")];
          const isShown: boolean[] = [];
          for (let i = 0; i < count; i += 1) {
            const at = start + i * step;
            samples.set([x[i]!, y[i]!, 0, scales.at(at - from)], i * STRIDE);
            isShown.push(this.isInView(x[i]!, y[i]!, at, 0.7));
          }
          return this.cut({ marker, start, step, samples }, isShown);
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

  private nearestSeam(x: number, y: number, at: number): { x: number; y: number } | null {
    const { owner } = this.snapshotAt(at);
    const sides = new Set(owner);
    let best: { x: number; y: number } | null = null;
    let least = Infinity;
    for (const a of sides) {
      for (const b of sides) {
        if (a >= b) continue;
        const spot = this.seamNear(a, b, x, y, at);
        if (!spot) continue;
        const distance = Math.hypot(spot.x - x, spot.y - y);
        if (distance < least) {
          least = distance;
          best = spot;
        }
      }
    }
    return least < this.grid.cell * 8 ? best : null;
  }
}

interface RideSpot extends FrontSpot {
  /** Degrees, for text along the front. */
  turn: number;
}

type Ride = (at: number) => RideSpot | null;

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

/** Weighted average over neighbouring samples; the ends lean on themselves. */
function smoothed(values: Float64Array, sigma: number): Float64Array {
  const reach = Math.ceil(sigma * 2.5);
  return values.map((_, i) => {
    let sum = 0;
    let total = 0;
    for (let d = -reach; d <= reach; d += 1) {
      const at = Math.min(values.length - 1, Math.max(0, i + d));
      const weight = Math.exp(-(d * d) / (2 * sigma * sigma));
      sum += values[at]! * weight;
      total += weight;
    }
    return sum / total;
  });
}
