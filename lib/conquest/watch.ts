import type { BattleStamp, CameraPose, LngLat, Scene, TroopMarker } from "@/types/war";
import { Curve } from "./curve";
import type { FlagUnit, WarFrame } from "./stage";
import type { Track, WarFilm } from "./types";

/** Land taken this many seconds ago has settled. */
const GLOW_SECONDS = 0.95;
/** Markers come and go gently, in seconds. */
const FADE_SECONDS = 0.22;
/** Values per sample: x, y, rotation and value. */
const STRIDE = 4;

/** Plays a war film: what to draw, where to look and where everything stands at any moment. */
export class WarReel {
  private readonly ticks: Curve;
  private readonly x: Curve;
  private readonly y: Curve;
  private readonly zoom: Curve;
  private readonly last: number;
  private readonly secondsPerStep: number;

  constructor(readonly film: WarFilm) {
    this.ticks = new Curve(film.ticks);
    this.x = new Curve(film.shots.map(([x]) => x));
    this.y = new Curve(film.shots.map(([, y]) => y));
    this.zoom = new Curve(film.shots.map(([, , zoom]) => zoom));
    this.last = Math.max(1, film.ticks.length - 1);
    this.secondsPerStep = film.seconds / this.last;
  }

  frameAt(position: number): WarFrame {
    const earlier = Math.max(0, position - GLOW_SECONDS / this.secondsPerStep);
    return {
      film: this.film,
      tick: this.ticks.at(position),
      before: this.ticks.at(earlier),
      units: this.unitsAt(position),
    };
  }

  poseAt(position: number): CameraPose {
    return {
      center: toLngLat(this.x.at(position), this.y.at(position)),
      zoom: this.zoom.at(position),
      bearing: 0,
      pitch: 0,
    };
  }

  markersAt(position: number): Pick<Scene, "troops" | "stamps"> {
    const { film } = this;
    return {
      troops: film.troops.flatMap((track) => {
        const at = this.sample(track, position);
        if (!at) return [];
        const troop: TroopMarker = {
          ...track.marker,
          position: at.position,
          rotation: at.rotation,
          value: Math.round(at.value),
          opacity: at.opacity,
        };
        return [troop];
      }),
      stamps: film.stamps.flatMap((track) => {
        const at = this.sample(track, position);
        if (!at) return [];
        const stamp: BattleStamp = {
          ...track.marker,
          position: at.position,
          scale: at.value,
          opacity: at.opacity,
        };
        return [stamp];
      }),
    };
  }

  private unitsAt(position: number): FlagUnit[] {
    const { units, flags } = this.film;
    return units.flatMap(({ flag, start, step, points }) => {
      const count = points.length / 2;
      const end = start + step * (count - 1);
      if (position < start || position > end) return [];
      const opacity = this.presence(start, end, position);
      if (opacity <= 0.01) return [];
      const [x, y] = [
        alongCurve(points, 2, 0, count, (position - start) / step),
        alongCurve(points, 2, 1, count, (position - start) / step),
      ];
      return [{ flag: flags[flag]!, position: toLngLat(x, y), opacity }];
    });
  }

  /** How far a marker has faded in or out. */
  private presence(start: number, end: number, position: number): number {
    // The first and the last keyframe show everything they have.
    const seconds = this.secondsPerStep / FADE_SECONDS;
    const fadeIn = start <= 0 ? 1 : (position - start) * seconds;
    const fadeOut = end >= this.last ? 1 : (end - position) * seconds;
    return Math.min(1, Math.max(0, Math.min(fadeIn, fadeOut)));
  }

  private sample<M>({ start, step, samples }: Track<M>, position: number) {
    const count = samples.length / STRIDE;
    const end = start + step * (count - 1);
    if (position < start || position > end) return null;
    const value = (offset: number) =>
      alongCurve(samples, STRIDE, offset, count, (position - start) / step);
    const opacity = this.presence(start, end, position);
    if (opacity <= 0.01) return null;
    return {
      position: toLngLat(value(0), value(1)),
      rotation: value(2),
      value: value(3),
      opacity: Math.round(opacity * 50) / 50,
    };
  }
}

/** Catmull and Rom: through every sample, without a jolt at any. */
function alongCurve(
  samples: Float64Array,
  stride: number,
  offset: number,
  count: number,
  place: number,
): number {
  const i = Math.max(0, Math.min(count - 2, Math.floor(place)));
  const t = place - i;
  const at = (n: number) => samples[Math.min(count - 1, Math.max(0, n)) * stride + offset]!;
  const [before, a, b, after] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
  return (
    a +
    0.5 *
      t *
      (b - before + t * (2 * before - 5 * a + 4 * b - after + t * (3 * (a - b) + after - before)))
  );
}

function toLngLat(x: number, y: number): LngLat {
  const lng = ((((x * 360) % 360) + 360) % 360) - 180;
  return [lng, (Math.atan(Math.sinh((0.5 - y) * 2 * Math.PI)) * 180) / Math.PI];
}
