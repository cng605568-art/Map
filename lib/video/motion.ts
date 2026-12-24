/** The entrances and exits of markers.css and hud.css, for a video that has no CSS. */

export type Ease = (t: number) => number;

/** The same curve as `cubic-bezier()` in CSS. */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number): Ease {
  const at = (a: number, b: number, s: number) =>
    3 * a * s * (1 - s) ** 2 + 3 * b * s ** 2 * (1 - s) + s ** 3;
  return (t) => {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    // `at` for x only ever rises, so halving the interval always finds the spot.
    let [low, high] = [0, 1];
    for (let i = 0; i < 22; i += 1) {
      const middle = (low + high) / 2;
      if (at(x1, x2, middle) < t) low = middle;
      else high = middle;
    }
    return at(y1, y2, (low + high) / 2);
  };
}

const easeOut = cubicBezier(0, 0, 0.58, 1);
const easeIn = cubicBezier(0.42, 0, 1, 1);
const easePanel = cubicBezier(0.2, 0.8, 0.2, 1);
const easePop = cubicBezier(0.2, 0.9, 0.25, 1);
const easeRing = cubicBezier(0.1, 0.7, 0.3, 1);

export interface Look {
  opacity: number;
  scale: number;
}

type Stop = Look & { at: number };

/** Between two stops the easing starts afresh, as between two CSS keyframes. */
function along(stops: readonly Stop[], t: number, ease: Ease): Look {
  const next = stops.findIndex((stop) => stop.at > t);
  const to = stops[next];
  const from = stops[next - 1];
  if (!to || !from) return stops[next === -1 ? stops.length - 1 : 0]!;
  const k = ease((t - from.at) / (to.at - from.at));
  return {
    opacity: from.opacity + (to.opacity - from.opacity) * k,
    scale: from.scale + (to.scale - from.scale) * k,
  };
}

const POP: readonly Stop[] = [
  { at: 0, opacity: 0, scale: 0.35 },
  { at: 0.55, opacity: 1, scale: 1.14 },
  { at: 1, opacity: 1, scale: 1 },
];
const FLASH: readonly Stop[] = [
  { at: 0, opacity: 1, scale: 1.1 },
  { at: 0.3, opacity: 0.95, scale: 1.9 },
  { at: 1, opacity: 0, scale: 2.5 },
];
const RING: readonly Stop[] = [
  { at: 0, opacity: 1, scale: 0.7 },
  { at: 0.4, opacity: 0.8, scale: 1.54 },
  { at: 1, opacity: 0, scale: 2.8 },
];

/** A stamp that has been there for `age` seconds. */
export function stampPop(age: number): Look {
  return along(POP, age / 0.3, easePop);
}

export function blastFlash(age: number): Look {
  return along(FLASH, age / 0.42, easeOut);
}

export function blastRing(age: number): Look {
  return along(RING, age / 0.56, easeRing);
}

export function headlineIn(age: number): number {
  return easePanel(age / 0.42);
}

export function headlineOut(age: number): number {
  return 1 - easeIn(age / 0.26);
}
