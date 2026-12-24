import type { MultiPolygon } from "geojson";
import type { Keyframe, TerritoryMap } from "@/types/war";
import { hermite, jointSlope } from "./curve";

/** Speed at the first and the last keyframe, as a share of the average on the way. */
const AT_REST = 0.35;

const areas = new WeakMap<MultiPolygon, number>();

/** Roughly how much land a territory is. Only ever compared with others of its kind. */
function landArea(territory: MultiPolygon | null | undefined): number {
  if (!territory) return 0;
  let area = areas.get(territory);
  if (area !== undefined) return area;
  area = 0;
  for (const polygon of territory.coordinates) {
    polygon.forEach((ring, index) => {
      let sum = 0;
      for (let i = 1; i < ring.length; i += 1) {
        const [ax = 0, ay = 0] = ring[i - 1]!;
        const [bx = 0, by = 0] = ring[i]!;
        sum += (bx - ax) * (Math.sin((ay * Math.PI) / 180) + Math.sin((by * Math.PI) / 180));
      }
      area! += (index === 0 ? 1 : -1) * Math.abs(sum);
    });
  }
  areas.set(territory, area);
  return area;
}

function changedLand(a: TerritoryMap, b: TerritoryMap): number {
  if (a === b) return 0;
  let sum = 0;
  for (const id of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (a[id] !== b[id]) sum += Math.abs(landArea(b[id]) - landArea(a[id]));
  }
  return sum;
}

/** Land per millisecond on the way from one keyframe to the next. Null at either end. */
function speedOf(keyframes: readonly Keyframe[], index: number): number | null {
  const from = keyframes[index];
  const to = keyframes[index + 1];
  if (!from || !to || !(from.transitionMs > 0)) return null;
  return changedLand(from.scene.territories, to.scene.territories) / from.transitionMs;
}

/**
 * Share of a transition done after a share `t` of its time. Fronts set off gently, roll
 * through the keyframes on the way at a speed between that of the two transitions that
 * meet there, and come to rest at the end, where each would otherwise start and stop.
 */
export function pacedShare(keyframes: readonly Keyframe[], index: number, t: number): number {
  if (t <= 0 || t >= 1) return t;
  const own = speedOf(keyframes, index);
  if (!own) return t;
  const slope = (neighbour: number | null) =>
    neighbour === null ? AT_REST : jointSlope(neighbour, own) / own;
  return hermite(
    0,
    1,
    slope(speedOf(keyframes, index - 1)),
    slope(speedOf(keyframes, index + 1)),
    t,
  );
}
