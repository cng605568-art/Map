/**
 * Keeps a conquest moving. The land already taken is what viewers judge the pace by, so a front
 * whose own timing would leave the map still for a while and then rush is eased towards taking
 * equal land in equal time. Fronts that already move well are left exactly as they are.
 */

const BINS = 96;
/** Playback time, and the least and most of the land that may have fallen by then. */
type Limits = readonly (readonly [time: number, least: number, most: number])[];

const ACCEPTABLE: Limits = [
  [0.05, 0.02, 0.14],
  [0.25, 0.12, 0.34],
  [0.5, 0.33, 0.67],
  [0.75, 0.66, 0.88],
  [0.95, 0.86, 0.99],
];
/** A front that has to be eased at all is brought well inside what is acceptable. */
const EVEN: Limits = [
  [0.05, 0.025, 0.1],
  [0.25, 0.19, 0.31],
  [0.5, 0.42, 0.58],
  [0.75, 0.69, 0.81],
  [0.95, 0.9, 0.975],
];
/** Never fully even: a stretch of time without any land in it must still pass. */
const MAX_EASING = 0.95;

/** Land by arrival time, 0..1. */
export class PaceMeter {
  private readonly land = new Float64Array(BINS);

  /** `area` is in squared radians. */
  add(time: number, area: number): void {
    const bin = Math.floor(Math.min(1, Math.max(0, time)) * BINS);
    this.land[Math.min(BINS - 1, bin)]! += area;
  }

  /** Adds the land under a Mercator grid, whose cells cover less ground towards the poles. */
  addField(
    { nx, ny, y0, h }: { nx: number; ny: number; y0: number; h: number },
    inside: Uint8Array,
    timeAt: (node: number) => number,
  ): void {
    for (let j = 0; j < ny; j++) {
      const cell = (h / Math.cosh(y0 + j * h)) ** 2;
      for (let n = j * nx; n < (j + 1) * nx; n++) if (inside[n]) this.add(timeAt(n), cell);
    }
  }

  steady(): boolean {
    const taken = this.takenByTime();
    return !taken || within(ACCEPTABLE, taken, 0);
  }

  /** Share of the land taken at each bin edge, or null when there is no land. */
  private takenByTime(): Float64Array | null {
    const taken = new Float64Array(BINS + 1);
    for (let i = 0; i < BINS; i++) taken[i + 1] = taken[i]! + this.land[i]!;
    const total = taken[BINS]!;
    if (!(total > 0)) return null;
    for (let i = 0; i <= BINS; i++) taken[i]! /= total;
    return taken;
  }

  /** New arrival time for an old one, or null when the pace is fine. */
  easing(): ((time: number) => number) | null {
    const taken = this.takenByTime();
    if (!taken || within(ACCEPTABLE, taken, 0)) return null;
    let easing = 0.1;
    while (easing < MAX_EASING && !within(EVEN, taken, easing)) easing += 0.05;
    easing = Math.min(easing, MAX_EASING);
    return (time) =>
      time <= 0 || time >= 1 ? time : time + easing * (sample(taken, time) - time);
  }
}

function sample(taken: Float64Array, time: number): number {
  const at = time * BINS;
  const i = Math.min(BINS - 1, Math.floor(at));
  return taken[i]! + (taken[i + 1]! - taken[i]!) * (at - i);
}

/** Whether the land taken stays within the limits once arrival times are eased by this much. */
function within(limits: Limits, taken: Float64Array, easing: number): boolean {
  let i = 0;
  const eased = (k: number) => (k / BINS) * (1 - easing) + taken[k]! * easing;
  return limits.every(([time, least, most]) => {
    while (i < BINS - 1 && eased(i + 1) < time) i++;
    const span = eased(i + 1) - eased(i);
    const share = taken[i]! + (taken[i + 1]! - taken[i]!) * ((time - eased(i)) / span);
    return share >= least && share <= most;
  });
}
