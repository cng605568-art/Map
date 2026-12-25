/**
 * A curve through evenly spaced values that never overshoots and never changes speed
 * abruptly: monotone cubic interpolation (Fritsch and Carlson).
 */
export class Curve {
  private readonly slopes: number[];

  constructor(private readonly values: readonly number[]) {
    const steps = values.slice(1).map((value, i) => value - values[i]!);
    this.slopes = values.map((_, i) => {
      const before = steps[i - 1];
      const after = steps[i];
      if (before === undefined || after === undefined) return before ?? after ?? 0;
      return jointSlope(before, after);
    });
  }

  at(position: number): number {
    const { values, slopes } = this;
    const last = values.length - 1;
    if (last < 0) return 0;
    if (position <= 0) return values[0]!;
    if (position >= last) return values[last]!;
    const i = Math.floor(position);
    return hermite(values[i]!, values[i + 1]!, slopes[i]!, slopes[i + 1]!, position - i);
  }
}

/** Speed at the joint of two stretches: none where the direction turns. */
export function jointSlope(before: number, after: number): number {
  return before * after <= 0 ? 0 : (2 * before * after) / (before + after);
}

export function hermite(a: number, b: number, slopeA: number, slopeB: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    a * (2 * t3 - 3 * t2 + 1) +
    b * (3 * t2 - 2 * t3) +
    slopeA * (t3 - 2 * t2 + t) +
    slopeB * (t3 - t2)
  );
}

/** Weighted average over neighbouring samples; the ends lean on themselves. */
export function smoothed(values: Float64Array, sigma: number): Float64Array {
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
