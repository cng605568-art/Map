import { counterSizePx } from "@/components/map/markers/markerMath";
import { Curve, smoothed } from "@/lib/conquest/curve";
import { spreadOf, WarMap, WarMoment } from "@/lib/conquest/flow";
import { grainAt } from "@/lib/conquest/grain";
import type { UnitTrack, WarFilm } from "@/lib/conquest/types";
import { clamp } from "@/lib/utils";
import type { Flag } from "@/types/war";
import type { Grid } from "./grid";
import { createRandom, type Random } from "./random";
import { type Frame, pixelsPerUnit, type Shot } from "./shots";
import type { War, WarEvent } from "./war";

/*
 * The armies in the field: small flags that line up along both sides of every front. Each
 * of them holds a place on the front as it is drawn, and keeps it while the front moves.
 * They spread out evenly, close ranks where a front gets shorter, and more march up where
 * it gets longer.
 *
 * Distances between units are in ems of a counter, so that ranks look the same in every
 * shot. Places are in squares of the war.
 */

/** Moments worked out per keyframe step. */
const SAMPLES = 8;
/** Distance between two units along the front, on average. */
const SPACING = 0.56;
/** How uneven that is: the least and the most room a unit takes, as a factor. */
const ROOM = [0.85, 1.5] as const;
/** From the front to the middle of a flag, for the first rank and for the second. */
const RANKS = [0.35, 0.7] as const;
const SECOND_RANK = 0.16;
/** Flags closer than this, across and down, hide each other. */
const TOO_CLOSE = { x: 0.36, y: 0.22 } as const;
/** New units start this far behind their place, and get there within a few samples. */
const MARCH = 0.75;
const MARCH_SAMPLES = 1.5;
/** Part of a side's units that may join it in one sample, and at least how many. */
const JOINING = 0.3;
const JOINING_LEAST = 14;
/** What is worked out around the picture, as a multiple of its size. */
const VIEW = 1.25;
/** Anything shown for fewer samples than this is left out. */
const SHORTEST = 5;
/** Smoothing over time, in samples. */
const SIGMA = 1.1;
/** Size of a bucket of front points, in squares. */
const BUCKET = 4;

/** Units that cross over to a new landing: how many, and how far they get in one step. */
const FLOTILLA = 5;
const EMS_PER_STEP = 9;
/** Shortest and longest crossing, in keyframe steps. */
const CROSSING_STEPS = [1.1, 2.6] as const;
/** Crossings of one side that may be under way at once. */
const MOST_CROSSINGS = 2;

/** A point on a front. The direction is from the land of `a` to that of `b`. */
interface FrontPoint {
  x: number;
  y: number;
  nx: number;
  ny: number;
  a: number;
  b: number;
}

type Place = [x: number, y: number];

interface Unit {
  side: number;
  country: number;
  /** Its place on the front, and the way to the enemy from there. */
  x: number;
  y: number;
  nx: number;
  ny: number;
  room: number;
  rank: number;
  born: number;
  /** Samples in a row that it has been hidden by another one. */
  crowded: number;
  isGone: boolean;
  path: number[];
}

export interface UnitOrders {
  grid: Grid;
  war: War;
  /** The film without markers. */
  film: WarFilm;
  shots: readonly Shot[];
  frame: Frame;
  sideOfCountry: readonly number[];
  flags: readonly Flag[];
  seed: number;
}

export function fieldUnits(orders: UnitOrders): Pick<WarFilm, "units" | "flags"> {
  return new Field(orders).run();
}

class Field {
  private readonly tickAt: Curve;
  private readonly shotAt: (at: number) => Shot;
  private readonly moment: WarMoment;
  private readonly random: Random;
  private readonly last: number;
  /** Entry of the moment that stands for each square of land, or -1. */
  private readonly entry: Int32Array;
  private readonly holder: Int8Array;
  private readonly units: Unit[] = [];
  private buckets = new Map<number, FrontPoint[]>();
  /** Cells of each country, to tell whose units are the closest. */
  private readonly homes: number[][];

  constructor(private readonly orders: UnitOrders) {
    const { film, shots, grid, seed, flags } = orders;
    this.last = film.ticks.length - 1;
    this.tickAt = new Curve(film.ticks);
    const x = new Curve(shots.map((shot) => shot.x));
    const y = new Curve(shots.map((shot) => shot.y));
    const zoom = new Curve(shots.map((shot) => shot.zoom));
    this.shotAt = (at) => ({ x: x.at(at), y: y.at(at), zoom: zoom.at(at) });
    this.random = createRandom(seed ^ 0x5f1a6);

    const map = new WarMap(film);
    this.moment = new WarMoment(map, spreadOf(film));
    const area = grid.width * grid.height;
    this.entry = new Int32Array(area).fill(-1);
    this.holder = new Int8Array(area).fill(-1);
    this.homes = flags.map(() => []);
    for (let c = 0; c < grid.count; c += 1) {
      const square = grid.row[c]! * grid.width + grid.column[c]!;
      this.entry[square] = map.entryAt[film.home[c]! * area + square]!;
      // A sixteenth of the cells is plenty for a distance.
      if (c % 16 === 0) this.homes[grid.country[c]!]!.push(c);
    }
    for (let c = 0; c < grid.count; c += 1) {
      const home = this.homes[grid.country[c]!]!;
      if (home.length === 0) home.push(c);
    }
  }

  run(): Pick<WarFilm, "units" | "flags"> {
    const samples = this.last * SAMPLES + 1;
    for (let k = 0; k < samples; k += 1) this.step(k);
    for (const unit of this.units) this.finish(unit);
    return { units: [...this.tracks, ...this.crossings()], flags: [...this.orders.flags] };
  }

  /* ------------------------------ fronts ------------------------------ */

  /** An em of a counter in squares. */
  private emAt(shot: Shot): number {
    const { frame, grid } = this.orders;
    return (
      counterSizePx(frame.width, frame.height, shot.zoom) / pixelsPerUnit(shot.zoom) / grid.cell
    );
  }

  private toSquares(shot: Shot): { x: number; y: number; halfX: number; halfY: number } {
    const { grid, frame } = this.orders;
    const perPx = 1 / pixelsPerUnit(shot.zoom) / grid.cell;
    return {
      x: (shot.x - grid.x0) / grid.cell,
      y: (shot.y - grid.y0) / grid.cell,
      halfX: (frame.width / 2) * perPx,
      halfY: (frame.height / 2) * perPx,
    };
  }

  /** Every front in and around the picture, where it is drawn. */
  private traceFronts(shot: Shot): FrontPoint[] {
    const { grid } = this.orders;
    const { width, height } = grid;
    const { entry, holder, moment } = this;
    const { shares } = moment;
    const sides = this.orders.film.sides.length;
    const view = this.toSquares(shot);
    const left = Math.max(1, Math.floor(view.x - view.halfX * VIEW));
    const right = Math.min(width - 2, Math.ceil(view.x + view.halfX * VIEW));
    const top = Math.max(1, Math.floor(view.y - view.halfY * VIEW));
    const bottom = Math.min(height - 2, Math.ceil(view.y + view.halfY * VIEW));
    for (let y = top - 1; y <= bottom + 1; y += 1) {
      for (let x = left - 1; x <= right + 1; x += 1) {
        const square = y * width + x;
        const at = entry[square]!;
        holder[square] = at === -1 ? -1 : moment.holderAt(at);
      }
    }
    const points: FrontPoint[] = [];
    this.buckets = new Map();
    for (let y = top; y <= bottom; y += 1) {
      for (let x = left; x <= right; x += 1) {
        const square = y * width + x;
        const a = holder[square]!;
        if (a === -1) continue;
        for (const [dx, dy] of [
          [1, 0],
          [0, 1],
        ] as const) {
          const other = square + dx + dy * width;
          const b = holder[other]!;
          if (b === -1 || b === a) continue;
          const lead = (at: number) => shares[at * sides + a]! - shares[at * sides + b]!;
          const here = lead(entry[square]!);
          const there = lead(entry[other]!);
          const t = here - there > 1e-6 ? here / (here - there) : 0.5;
          const qx = x + 0.5 + dx * t;
          const qy = y + 0.5 + dy * t;
          // The line is drawn moved by the grain of the ground.
          const [gx, gy] = grainAt(qx, qy);
          const point = { x: qx - gx, y: qy - gy, nx: dx, ny: dy, a, b };
          points.push(point);
          const key = bucketOf(point.x, point.y);
          const bucket = this.buckets.get(key);
          if (bucket) bucket.push(point);
          else this.buckets.set(key, [point]);
        }
      }
    }
    return points;
  }

  /** The front of a side near a place, averaged. Null when there is none within reach. */
  private frontNear(
    side: number,
    x: number,
    y: number,
    sigma: number,
    reach: number,
  ): { x: number; y: number; nx: number; ny: number } | null {
    let [sum, px, py, nx, ny] = [0, 0, 0, 0, 0];
    const span = Math.ceil(reach / BUCKET);
    const column = Math.floor(x / BUCKET);
    const row = Math.floor(y / BUCKET);
    for (let j = row - span; j <= row + span; j += 1) {
      for (let i = column - span; i <= column + span; i += 1) {
        for (const point of this.buckets.get(j * 4096 + i) ?? []) {
          if (point.a !== side && point.b !== side) continue;
          const apart = (point.x - x) ** 2 + (point.y - y) ** 2;
          if (apart > reach * reach) continue;
          const weight = Math.exp(-apart / (2 * sigma * sigma));
          const sign = point.a === side ? weight : -weight;
          sum += weight;
          px += point.x * weight;
          py += point.y * weight;
          nx += point.nx * sign;
          ny += point.ny * sign;
        }
      }
    }
    if (sum < 1e-9) return null;
    const length = Math.hypot(nx, ny);
    // The rim of a tiny pocket points every way at once.
    if (length < sum * 0.08) return null;
    return { x: px / sum, y: py / sum, nx: nx / length, ny: ny / length };
  }

  /* ------------------------------ units ------------------------------ */

  private readonly tracks: UnitTrack[] = [];

  private step(k: number): void {
    const { film, war } = this.orders;
    const at = k / SAMPLES;
    const tick = this.tickAt.at(at);
    this.moment.seek(tick);
    const shot = this.shotAt(at);
    const em = this.emAt(shot);
    const spacing = SPACING * em;
    const points = this.traceFronts(shot);
    const { fighting } = snapshotAt(war, tick);

    const units = this.units.filter((unit) => !unit.isGone);
    const sigma = Math.max(0.9, em * 0.4);
    const hold = (unit: Unit): boolean => {
      const front =
        this.frontNear(unit.side, unit.x, unit.y, sigma, sigma * 3) ??
        this.frontNear(unit.side, unit.x, unit.y, spacing, spacing * 2.6);
      if (!front) return false;
      Object.assign(unit, front);
      return true;
    };
    for (const unit of units) {
      if (!fighting[unit.country] || !hold(unit)) unit.isGone = true;
    }
    const standing = units.filter((unit) => !unit.isGone);
    this.spread(standing, spacing);
    this.spread(standing, spacing);
    for (const unit of standing) if (!hold(unit) || unit.crowded > 1) unit.isGone = true;

    const isOpening = k === 0;
    film.sides.forEach((_, side) => {
      this.reinforce(side, k, points, spacing, fighting, isOpening);
    });
    if (isOpening) {
      // They have been here for a while, and sorted themselves out.
      for (let i = 0; i < 12; i += 1) {
        const all = this.units.filter((unit) => !unit.isGone);
        this.spread(all, spacing);
        for (const unit of all) if (!hold(unit)) unit.isGone = true;
      }
    }

    const alive = this.units.filter((unit) => !unit.isGone);
    const places = alive.map((unit) => this.placeOf(unit, k, em));
    this.countCrowds(alive, places, em);
    alive.forEach((unit, i) => unit.path.push(...places[i]!));
    for (const unit of this.units) if (unit.isGone) this.finish(unit);
    this.units.splice(0, this.units.length, ...alive);
  }

  /** Units of one side that stand too close push each other along the front. */
  private spread(units: readonly Unit[], spacing: number): void {
    const push = units.map(() => 0);
    for (let i = 0; i < units.length; i += 1) {
      const a = units[i]!;
      for (let j = i + 1; j < units.length; j += 1) {
        const b = units[j]!;
        if (a.side !== b.side) continue;
        const room = ((a.room + b.room) / 2) * spacing;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        if (Math.abs(dx) > room || Math.abs(dy) > room) continue;
        const apart = Math.hypot(dx, dy);
        // Not across a narrow neck of land, where the enemy is on the other side.
        if (apart >= room || a.nx * b.nx + a.ny * b.ny < -0.3) continue;
        const along = dx * -a.ny + dy * a.nx;
        const force = (room - apart) * 0.36;
        push[i]! -= along >= 0 ? force : -force;
        const back = dx * -b.ny + dy * b.nx;
        push[j]! += back >= 0 ? force : -force;
      }
    }
    const most = spacing * 0.4;
    units.forEach((unit, i) => {
      const by = Math.max(-most, Math.min(most, push[i]!));
      unit.x += -unit.ny * by;
      unit.y += unit.nx * by;
    });
  }

  /** Where the front bends or a pocket shrinks, flags end up on top of each other. */
  private countCrowds(units: readonly Unit[], places: readonly Place[], em: number): void {
    const isHidden = units.map(() => false);
    for (let i = 0; i < units.length; i += 1) {
      const [ax, ay] = places[i]!;
      for (let j = i + 1; j < units.length; j += 1) {
        const [bx, by] = places[j]!;
        if (Math.abs(ax - bx) > TOO_CLOSE.x * em || Math.abs(ay - by) > TOO_CLOSE.y * em) continue;
        // The one that came last leaves.
        isHidden[units[i]!.born > units[j]!.born ? i : j] = true;
      }
    }
    units.forEach((unit, i) => {
      unit.crowded = isHidden[i] ? unit.crowded + 1 : 0;
    });
  }

  /** Sends units to where the front of a side has none. */
  private reinforce(
    side: number,
    k: number,
    points: readonly FrontPoint[],
    spacing: number,
    fighting: readonly boolean[],
    isOpening: boolean,
  ): void {
    const own = this.units.filter((unit) => unit.side === side && !unit.isGone);
    let left = isOpening ? Infinity : Math.max(JOINING_LEAST, Math.ceil(own.length * JOINING));
    const count = points.length;
    if (count === 0) return;
    // Starting anywhere, so that a long front does not fill up from one end.
    const first = Math.floor(this.random() * count);
    // A stride without common factors visits every point once.
    for (let i = 0; i < count && left > 0; i += 1) {
      const point = points[(first + i) % count]!;
      if (point.a !== side && point.b !== side) continue;
      const sign = point.a === side ? 1 : -1;
      const room = ROOM[0] + (ROOM[1] - ROOM[0]) * this.random() ** 1.5;
      const isTaken = own.some((unit) => {
        const reach = ((unit.room + room) / 2) * spacing * 0.92;
        const dx = Math.abs(unit.x - point.x);
        const dy = Math.abs(unit.y - point.y);
        return (
          dx < reach &&
          dy < reach &&
          dx * dx + dy * dy < reach * reach &&
          // The other side of a narrow neck of land is another place, unless it is very narrow.
          ((unit.nx * point.nx + unit.ny * point.ny) * sign > -0.3 ||
            dx * dx + dy * dy < reach * reach * 0.4)
        );
      });
      if (isTaken) continue;
      const front = this.frontNear(
        side,
        point.x,
        point.y,
        Math.max(0.9, spacing * 0.4),
        spacing * 1.3,
      );
      const country = this.countryNear(side, point.x, point.y, fighting);
      if (!front || country === -1) continue;
      const unit: Unit = {
        side,
        country,
        ...front,
        room,
        rank: (this.random() < SECOND_RANK ? RANKS[1] : RANKS[0]) + (this.random() - 0.5) * 0.1,
        born: isOpening ? -100 : k,
        crowded: 0,
        isGone: false,
        path: [],
      };
      own.push(unit);
      this.units.push(unit);
      left -= 1;
    }
  }

  /** Allies fight side by side: mostly those from close by, and always some from afar. */
  private countryNear(side: number, x: number, y: number, fighting: readonly boolean[]): number {
    const { grid, sideOfCountry } = this.orders;
    const allies = sideOfCountry.flatMap((s, country) =>
      s === side && fighting[country] ? [country] : [],
    );
    if (allies.length <= 1) return allies[0] ?? -1;
    const scale = Math.hypot(grid.width, grid.height) * 0.07;
    const weights = allies.map((country) => {
      let least = Infinity;
      for (const c of this.homes[country]!) {
        least = Math.min(least, Math.hypot(grid.column[c]! - x, grid.row[c]! - y));
      }
      return 0.05 + Math.exp(-least / scale);
    });
    let pick = this.random() * weights.reduce((a, b) => a + b, 0);
    return allies.find((_, i) => (pick -= weights[i]!) <= 0) ?? allies[0]!;
  }

  /** Where the flag stands: behind the front, but never outside its own land. */
  private placeOf(unit: Unit, k: number, em: number): Place {
    const { grid } = this.orders;
    const march = MARCH * Math.exp(-(k - unit.born) / MARCH_SAMPLES);
    for (const share of [1, 0.6, 0.3]) {
      const back = (unit.rank + march) * em * share;
      const x = unit.x - unit.nx * back;
      const y = unit.y - unit.ny * back;
      const [column, row] = [Math.floor(x), Math.floor(y)];
      if (column < 0 || row < 0 || column >= grid.width || row >= grid.height) continue;
      if (this.holder[row * grid.width + column] === unit.side) return [x, y];
    }
    return [unit.x - unit.nx * em * 0.12, unit.y - unit.ny * em * 0.12];
  }

  /** Turns the path of a unit that is no longer needed into a track. */
  private finish(unit: Unit): void {
    const count = unit.path.length / 2;
    if (count < SHORTEST) return;
    const { grid } = this.orders;
    const shift = grid.west / 360 + 0.5;
    const start = Math.max(0, unit.born) / SAMPLES;
    const points = new Float64Array(count * 2);
    for (const axis of [0, 1] as const) {
      const values = Float64Array.from({ length: count }, (_, i) => unit.path[i * 2 + axis]!);
      const calm = smoothed(values, SIGMA);
      calm.forEach((value, i) => {
        points[i * 2 + axis] =
          axis === 0 ? grid.x0 + value * grid.cell + shift : grid.y0 + value * grid.cell;
      });
    }
    this.tracks.push({ flag: unit.country, start, step: 1 / SAMPLES, points });
  }

  /* ---------------------------- landings ---------------------------- */

  /** Small fleets on their way to every landing. They arrive the moment it begins. */
  private crossings(): UnitTrack[] {
    const { grid, war, sideOfCountry } = this.orders;
    const shift = grid.west / 360 + 0.5;
    const tracks: UnitTrack[] = [];
    const under: { side: number; from: number; to: number }[] = [];
    for (const event of war.events) {
      if (event.kind !== "landing" || event.from === -1 || event.cell === -1) continue;
      const arrival = this.momentOf(event);
      const [fromX, fromY] = [grid.centreX(event.from), grid.centreY(event.from)];
      const [toX, toY] = [grid.centreX(event.cell), grid.centreY(event.cell)];
      const length = Math.hypot(toX - fromX, toY - fromY) || 1;
      const ems = length / grid.cell / this.emAt(this.shotAt(arrival));
      const steps = clamp(ems / EMS_PER_STEP, ...CROSSING_STEPS);
      const start = Math.max(0, arrival - steps);
      if (arrival - start < 0.4) continue;
      const busy = under.filter(({ side, to }) => side === event.side && to > start);
      if (busy.length >= MOST_CROSSINGS) continue;
      under.push({ side: event.side, from: start, to: arrival });
      const { fighting } = snapshotAt(war, event.tick);
      const [ux, uy] = [(toX - fromX) / length, (toY - fromY) / length];
      const count = Math.max(2, Math.round((arrival - start) * SAMPLES) + 1);
      const step = (arrival - start) / (count - 1);
      for (let n = 0; n < FLOTILLA; n += 1) {
        const country = this.countryNear(
          event.side,
          grid.column[event.from]!,
          grid.row[event.from]!,
          fighting,
        );
        if (country === -1 || sideOfCountry[country] !== event.side) continue;
        // Two ahead, three behind, none of them exactly in line.
        const aside = (n < 2 ? n - 0.5 : n - 3) * 0.95 + (this.random() - 0.5) * 0.2;
        const behind = (n < 2 ? 0 : 0.75) + this.random() * 0.25;
        const points = new Float64Array(count * 2);
        for (let i = 0; i < count; i += 1) {
          const t = i / (count - 1);
          const way = length * (t * t * (3 - 2 * t));
          const shot = this.shotAt(start + i * step);
          const em = this.emAt(shot) * grid.cell;
          points[i * 2] = fromX + ux * (way - behind * em) - uy * aside * em + shift;
          points[i * 2 + 1] = fromY + uy * (way - behind * em) + ux * aside * em;
        }
        tracks.push({ flag: country, start, step, points });
      }
    }
    return tracks;
  }

  /** Place of an event on the timeline, in keyframes. */
  private momentOf({ tick }: WarEvent): number {
    let [low, high] = [0, this.last];
    for (let i = 0; i < 24; i += 1) {
      const middle = (low + high) / 2;
      if (this.tickAt.at(middle) < tick) low = middle;
      else high = middle;
    }
    return high;
  }
}

function bucketOf(x: number, y: number): number {
  return Math.floor(y / BUCKET) * 4096 + Math.floor(x / BUCKET);
}

function snapshotAt({ snapshots }: War, tick: number) {
  let low = 0;
  let high = snapshots.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (snapshots[middle]!.tick <= tick) low = middle;
    else high = middle - 1;
  }
  return snapshots[low]!;
}
