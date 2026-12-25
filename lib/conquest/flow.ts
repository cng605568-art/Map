import type { WarFilm } from "./types";

/** Weights of a square's own cell and the two beyond on either side. */
const KERNEL = [1 / 16, 4 / 16, 6 / 16, 4 / 16, 1 / 16] as const;
const REACH = 2;
/** How long a square takes to change hands, in seconds either side of its moment. */
const SPREAD_SECONDS = 0.55;
const MIN_SPREAD_TICKS = 3.2;

/** Squares that need drawing again, per home. `right` and `bottom` are included. */
export interface DirtyRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Share of a change done, for `u` from -1 to 1 around its moment. Starts and ends at rest. */
function ease(u: number): number {
  if (u <= -1) return 0;
  if (u >= 1) return 1;
  return 0.5 + (15 / 16) * (u - (2 * u * u * u) / 3 + u ** 5 / 5);
}

/** Ticks either side of its moment that a square takes to change hands. */
export function spreadOf(film: Pick<WarFilm, "ticks" | "seconds">): number {
  const ticks = film.ticks[film.ticks.length - 1] ?? 1;
  return Math.max(MIN_SPREAD_TICKS, (ticks * SPREAD_SECONDS) / Math.max(1, film.seconds));
}

/** What every moment of a war has in common. */
export class WarMap {
  readonly sides: number;
  readonly count: number;
  /** Entry at home * area + square, or -1. */
  readonly entryAt: Int32Array;
  /** Makes up for neighbours outside the land looked at. */
  readonly gain: Float32Array;
  /** Entries that show each cell: `entries[first[c]]` up to `entries[first[c + 1]]`. */
  readonly first: Int32Array;
  readonly entries: Int32Array;

  constructor(readonly film: WarFilm) {
    const { squares, cells, grid, lands, home } = film;
    const area = grid.width * grid.height;
    this.sides = film.sides.length;
    this.count = squares.length;
    this.entryAt = new Int32Array(area * lands.length).fill(-1);
    squares.forEach((square, entry) => {
      this.entryAt[square] = entry;
    });
    this.gain = new Float32Array(this.count);
    for (let entry = 0; entry < this.count; entry += 1) {
      let sum = 0;
      this.around(entry, (_, weight) => {
        sum += weight;
      });
      this.gain[entry] = 1 / sum;
    }
    this.first = new Int32Array(home.length + 1);
    for (const cell of cells) this.first[cell + 1]! += 1;
    for (let c = 0; c < home.length; c += 1) this.first[c + 1]! += this.first[c]!;
    this.entries = new Int32Array(this.count);
    const next = this.first.slice();
    cells.forEach((cell, entry) => {
      this.entries[next[cell]!++] = entry;
    });
  }

  /** Visits the entries within reach of one, on the same home's sheet. */
  around(entry: number, visit: (other: number, weight: number) => void): void {
    const { squares, grid } = this.film;
    const { width, height } = grid;
    const area = width * height;
    const at = squares[entry]!;
    const square = at % area;
    const sheet = at - square;
    const x = square % width;
    const y = (square - x) / width;
    for (let dy = -REACH; dy <= REACH; dy += 1) {
      if (y + dy < 0 || y + dy >= height) continue;
      for (let dx = -REACH; dx <= REACH; dx += 1) {
        if (x + dx < 0 || x + dx >= width) continue;
        const other = this.entryAt[sheet + (y + dy) * width + x + dx]!;
        if (other !== -1) visit(other, KERNEL[dx + REACH]! * KERNEL[dy + REACH]!);
      }
    }
  }
}

/**
 * Who holds what at one moment, as shares that blend smoothly over space and time. The
 * front between two sides runs where their shares are equal, so it glides from square to
 * square instead of jumping.
 */
export class WarMoment {
  /** Share of each side, per entry. */
  readonly shares: Float32Array;
  readonly dirty: (DirtyRect | null)[];
  private readonly done: Float32Array;
  private low = 0;
  private high = 0;
  private readonly end: number;

  /** `spread` is how long a square takes to change hands, in ticks either side of its moment. */
  constructor(
    private readonly map: WarMap,
    private readonly spread: number,
  ) {
    const { film, sides, count } = map;
    this.shares = new Float32Array(count * sides);
    film.cells.forEach((cell, entry) => {
      const holder = film.home[cell]!;
      map.around(entry, (other, weight) => {
        this.shares[other * sides + holder]! += weight * map.gain[other]!;
      });
    });
    this.done = new Float32Array(film.flips.tick.length);
    this.end = film.ticks[film.ticks.length - 1] ?? 0;
    this.dirty = film.lands.map(() => ({
      left: 0,
      top: 0,
      right: film.grid.width - 1,
      bottom: film.grid.height - 1,
    }));
  }

  /** Nothing has changed yet at the very start, and nothing is left undone at the end. */
  private progress(flip: number, tick: number): number {
    if (tick <= 0) return 0;
    if (tick >= this.end) return 1;
    const at = this.map.film.flips.tick[flip]!;
    const { spread } = this;
    const from = ease(-at / spread);
    const to = ease((this.end - at) / spread);
    return (ease((tick - at) / spread) - from) / (to - from);
  }

  seek(tick: number): void {
    const { tick: ticks } = this.map.film.flips;
    let low = firstAfter(ticks, tick - this.spread);
    let high = firstAfter(ticks, tick + this.spread);
    if (tick <= 0) low = high = 0;
    if (tick >= this.end) low = high = ticks.length;
    // Everything that was under way, is under way now, or was passed in between.
    for (let i = Math.min(low, this.low); i < Math.max(high, this.high); i += 1) {
      const progress = this.progress(i, tick);
      const change = progress - this.done[i]!;
      if (change === 0) continue;
      this.done[i] = progress;
      this.shift(i, change);
    }
    this.low = low;
    this.high = high;
  }

  private shift(flip: number, amount: number): void {
    const { map, shares } = this;
    const { film, sides } = map;
    const cell = film.flips.cell[flip]!;
    const from = film.flips.from[flip]!;
    const to = film.flips.to[flip]!;
    for (let i = map.first[cell]!; i < map.first[cell + 1]!; i += 1) {
      const entry = map.entries[i]!;
      map.around(entry, (other, weight) => {
        const moved = weight * map.gain[other]! * amount;
        shares[other * sides + from]! -= moved;
        shares[other * sides + to]! += moved;
      });
      this.touch(film.squares[entry]!);
    }
  }

  private touch(at: number): void {
    const { width, height } = this.map.film.grid;
    const square = at % (width * height);
    const sheet = (at - square) / (width * height);
    const x = square % width;
    const y = (square - x) / width;
    const rect = this.dirty[sheet] ?? { left: x, top: y, right: x, bottom: y };
    rect.left = Math.min(rect.left, Math.max(0, x - REACH));
    rect.top = Math.min(rect.top, Math.max(0, y - REACH));
    rect.right = Math.max(rect.right, Math.min(width - 1, x + REACH));
    rect.bottom = Math.max(rect.bottom, Math.min(height - 1, y + REACH));
    this.dirty[sheet] = rect;
  }

  /** The side with the largest share at an entry. */
  holderAt(entry: number): number {
    const { sides } = this.map;
    let best = 0;
    for (let s = 1; s < sides; s += 1) {
      if (this.shares[entry * sides + s]! > this.shares[entry * sides + best]!) best = s;
    }
    return best;
  }
}

/** Index of the first of the ascending values that is larger. */
function firstAfter(values: Float32Array, value: number): number {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (values[middle]! <= value) low = middle + 1;
    else high = middle;
  }
  return low;
}
