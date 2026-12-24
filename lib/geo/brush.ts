import type { Position } from "geojson";
import { type Region, EARTH_RADIUS_KM, EMPTY_REGION, LNG_LIMIT, SCALE, cross, makeRing } from "./fixed";
import { overlay } from "./overlay";

const RAD = Math.PI / 180;
const KM_PER_DEGREE = EARTH_RADIUS_KM * RAD;

/** Web Mercator ends just beyond this, and brush circles degenerate at the poles. */
export const MAX_LATITUDE = 85;

/** A stroke position: longitude (unwrapped, may pass ±180) and Mercator y, both in degrees. */
export interface PathPoint {
  x: number;
  y: number;
}

export interface PathSegment {
  from: PathPoint;
  to: PathPoint;
}

function mercatorY(lat: number): number {
  return Math.asinh(Math.tan(lat * RAD)) / RAD;
}

function latitudeOf(y: number): number {
  return Math.atan(Math.sinh(y * RAD)) / RAD;
}

/** Enough corners that the outline looks round on screen, few enough to stay cheap. */
export function brushSteps(radiusKm: number): number {
  return 32 + 4 * Math.round(Math.min(1, Math.max(0, radiusKm / 250)) * 4);
}

/** Geodesic circle in grid units, counter-clockwise. Matches `turf.circle`. */
function circleUnits(lng: number, lat: number, radiusKm: number, steps: number): number[] {
  const phi = lat * RAD;
  const delta = radiusKm / EARTH_RADIUS_KM;
  const out: number[] = [];
  for (let i = 0; i < steps; i += 1) {
    const bearing = (-2 * Math.PI * i) / steps;
    const phi2 = Math.asin(
      Math.sin(phi) * Math.cos(delta) + Math.cos(phi) * Math.sin(delta) * Math.cos(bearing),
    );
    const dLng = Math.atan2(
      Math.sin(bearing) * Math.sin(delta) * Math.cos(phi),
      Math.cos(delta) - Math.sin(phi) * Math.sin(phi2),
    );
    const clamped = Math.min(MAX_LATITUDE, Math.max(-MAX_LATITUDE, phi2 / RAD));
    const x = Math.round((lng + dLng / RAD) * SCALE);
    const y = Math.round(clamped * SCALE);
    const n = out.length;
    if (n === 0 || out[n - 2] !== x || out[n - 1] !== y) out.push(x, y);
  }
  return out;
}

/** Counter-clockwise convex hull of interleaved integer points (monotone chain). */
function convexHull(points: readonly number[]): number[] {
  const order: [number, number][] = [];
  for (let i = 0; i < points.length; i += 2) order.push([points[i]!, points[i + 1]!]);
  order.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = (input: readonly [number, number][]): [number, number][] => {
    const chain: [number, number][] = [];
    for (const p of input) {
      while (chain.length >= 2) {
        const a = chain[chain.length - 2]!;
        const b = chain[chain.length - 1]!;
        if (cross(b[0] - a[0], b[1] - a[1], p[0] - a[0], p[1] - a[1]) > 0) break;
        chain.pop();
      }
      chain.push(p);
    }
    chain.pop();
    return chain;
  };
  return [...half(order), ...half(order.reverse())].flat();
}

/** The part of a polygon on one side of a meridian. */
function cutAtMeridian(points: readonly number[], limit: number, keepWest: boolean): number[] {
  const out: number[] = [];
  const n = points.length;
  for (let i = 0; i < n; i += 2) {
    const ax = points[i]!;
    const ay = points[i + 1]!;
    const bx = points[(i + 2) % n]!;
    const by = points[(i + 3) % n]!;
    const aIn = keepWest ? ax <= limit : ax >= limit;
    const bIn = keepWest ? bx <= limit : bx >= limit;
    if (aIn) out.push(ax, ay);
    if (aIn !== bIn && ax !== limit && bx !== limit) {
      out.push(limit, Math.round(ay + ((limit - ax) / (bx - ax)) * (by - ay)));
    }
  }
  return out;
}

/** Splits a polygon that sticks out past ±180 so both halves lie on the map. */
function wrapToRegion(points: readonly number[]): Region {
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < points.length; i += 2) {
    min = Math.min(min, points[i]!);
    max = Math.max(max, points[i]!);
  }
  const place = (part: readonly number[], shift: number): Region => {
    if (part.length < 6) return EMPTY_REGION;
    const ring = makeRing(Int32Array.from(part, (v, i) => (i % 2 === 0 ? v + shift : v)));
    return ring.area2 > 0 ? [ring] : EMPTY_REGION;
  };
  if (max > LNG_LIMIT) {
    return [
      ...place(cutAtMeridian(points, LNG_LIMIT, true), 0),
      ...place(cutAtMeridian(points, LNG_LIMIT, false), -2 * LNG_LIMIT),
    ];
  }
  if (min < -LNG_LIMIT) {
    return [
      ...place(cutAtMeridian(points, -LNG_LIMIT, false), 0),
      ...place(cutAtMeridian(points, -LNG_LIMIT, true), 2 * LNG_LIMIT),
    ];
  }
  return place(points, 0);
}

function toPathPoint(position: Position, near: PathPoint | null): PathPoint | null {
  const lng = position[0];
  const lat = position[1];
  if (lng === undefined || lat === undefined || !Number.isFinite(lng) || !Number.isFinite(lat)) {
    return null;
  }
  // Stay on the same copy of the world as the previous point.
  const base = near ? near.x : 0;
  const x = lng - 360 * Math.round((lng - base) / 360);
  return { x, y: mercatorY(Math.min(MAX_LATITUDE, Math.max(-MAX_LATITUDE, lat))) };
}

/**
 * Everything the brush covers while its centre travels along a segment that is straight on
 * screen: the hull of a circle at either end. Long ones are taken in several pieces, because
 * a circle of fixed size in km grows on the map towards the poles.
 */
function sweepSegment({ from, to }: PathSegment, radiusKm: number): Region {
  const steps = brushSteps(radiusKm);
  const shift = -360 * Math.round((from.x + to.x) / 720);
  const latFrom = latitudeOf(from.y);
  const latTo = latitudeOf(to.y);
  const tilt = Math.tan(Math.max(Math.abs(latFrom), Math.abs(latTo)) * RAD) * RAD + 1e-4;
  const longest = Math.sqrt((0.16 * radiusKm) / KM_PER_DEGREE / tilt);
  const pieces = Math.min(64, Math.max(1, Math.ceil(Math.abs(latTo - latFrom) / longest)));
  let region: Region = EMPTY_REGION;
  let previous = circleUnits(from.x + shift, latFrom, radiusKm, steps);
  if (from.x === to.x && from.y === to.y) return wrapToRegion(previous);
  for (let i = 1; i <= pieces; i += 1) {
    const t = i / pieces;
    const lng = from.x + (to.x - from.x) * t + shift;
    const circle = circleUnits(lng, latitudeOf(from.y + (to.y - from.y) * t), radiusKm, steps);
    const piece = wrapToRegion(convexHull(previous.concat(circle)));
    region = overlay(region, piece, "union").region;
    previous = circle;
  }
  return region;
}

export function sweepPath(segments: readonly PathSegment[], radiusKm: number): Region {
  let region: Region = EMPTY_REGION;
  for (const segment of segments) {
    region = overlay(region, sweepSegment(segment, radiusKm), "union").region;
  }
  return region;
}

/** The capsule between two positions; a plain circle when they coincide. */
export function sweepBetween(from: Position, to: Position, radiusKm: number): Region {
  const a = toPathPoint(from, null);
  const b = toPathPoint(to, a);
  return a && b ? sweepPath([{ from: a, to: b }], radiusKm) : EMPTY_REGION;
}

/** How far a stroke may be straightened, as a share of its radius: below a pixel in practice. */
const STRAIGHTEN = 0.01;
const WINDOW_LIMIT = 48;

/**
 * Turns raw pointer samples into few straight segments. Without it every mouse event would
 * leave vertices on both sides of the stroke, and a minute of painting would add thousands.
 */
export class BrushPath {
  private anchor: PathPoint | null = null;
  private pending: PathPoint[] = [];

  constructor(private readonly radiusKm: number) {}

  /** Adds samples; returns the segments that are now final. */
  push(points: readonly Position[]): PathSegment[] {
    const settled: PathSegment[] = [];
    for (const position of points) {
      const last = this.pending[this.pending.length - 1] ?? this.anchor;
      const point = toPathPoint(position, last);
      if (!point) continue;
      if (!this.anchor || !last) {
        this.anchor = point;
        continue;
      }
      if (point.x === last.x && point.y === last.y) continue;
      if (this.pending.length >= WINDOW_LIMIT || !this.isStraightTo(this.anchor, point)) {
        settled.push({ from: this.anchor, to: last });
        this.anchor = last;
        this.pending = [];
      }
      this.pending.push(point);
    }
    return settled;
  }

  /** The segment still following the pointer. */
  tail(): PathSegment | null {
    if (!this.anchor) return null;
    return { from: this.anchor, to: this.pending[this.pending.length - 1] ?? this.anchor };
  }

  private isStraightTo(anchor: PathPoint, end: PathPoint): boolean {
    const kmPerUnit = KM_PER_DEGREE * Math.cos(latitudeOf(end.y) * RAD);
    const limit = (STRAIGHTEN * this.radiusKm) / kmPerUnit;
    const dx = end.x - anchor.x;
    const dy = end.y - anchor.y;
    const length2 = dx * dx + dy * dy;
    return this.pending.every((p) => {
      const t =
        length2 === 0
          ? 0
          : Math.min(1, Math.max(0, ((p.x - anchor.x) * dx + (p.y - anchor.y) * dy) / length2));
      return Math.hypot(p.x - anchor.x - t * dx, p.y - anchor.y - t * dy) <= limit;
    });
  }
}
