import type { Position } from "geojson";
import type { FactionId, LngLat, TerritoryMap } from "@/types/war";
import { EARTH_RADIUS_KM } from "./fixed";

export interface FrontSides {
  /** Degrees to `rotate()` a label so it runs along the front, within -90..90. */
  angle: number;
  /** The closest point on the front. */
  nearest: LngLat;
  left: FactionId | null;
  right: FactionId | null;
  /** Unit vector on screen (x right, y down) from the front into the `right` side. */
  normal: [number, number];
}

const RAD = Math.PI / 180;
const KM_PER_DEGREE = EARTH_RADIUS_KM * RAD;

/** Two borders this close, as a share of the search distance, face each other as one front. */
const FACING_SHARE = 0.04;
/** Stretch of front that decides the angle, as a share of the search distance. */
const WINDOW_SHARE = 0.6;

/** A border segment in local km on screen: x right, y down, the queried point at 0,0. */
interface Segment {
  faction: FactionId;
  ring: readonly Position[];
  index: number;
  ax: number;
  ay: number;
  bx: number;
  by: number;
}

function mercatorY(lat: number): number {
  return Math.asinh(Math.tan(Math.min(89, Math.max(-89, lat)) * RAD)) / RAD;
}

/** Web Mercator around one point, scaled so that distances near it read as km. */
class LocalScreen {
  private readonly scale: number;
  private readonly y0: number;

  constructor(private readonly origin: LngLat) {
    this.scale = KM_PER_DEGREE * Math.cos(Math.min(85, Math.abs(origin[1])) * RAD);
    this.y0 = mercatorY(origin[1]);
  }

  lngOffset(lng: number): number {
    const d = lng - this.origin[0];
    return d > 180 ? d - 360 : d < -180 ? d + 360 : d;
  }

  segment(faction: FactionId, ring: readonly Position[], index: number): Segment {
    const a = ring[index]!;
    const b = ring[index + 1]!;
    const ax = this.lngOffset(a[0]!) * this.scale;
    return {
      faction,
      ring,
      index,
      ax,
      ay: this.y(a[1]!),
      bx: ax + (b[0]! - a[0]!) * this.scale,
      by: this.y(b[1]!),
    };
  }

  private y(lat: number): number {
    return (this.y0 - mercatorY(lat)) * this.scale;
  }

  unproject(x: number, y: number): LngLat {
    const lng = this.origin[0] + x / this.scale;
    const lat = Math.atan(Math.sinh((this.y0 - y / this.scale) * RAD)) / RAD;
    return [lng > 180 ? lng - 360 : lng < -180 ? lng + 360 : lng, lat];
  }

  /** Half-size in degrees of a box that contains everything within `km`. */
  reach(km: number): { lng: number; south: number; north: number } {
    const lng = km / this.scale;
    return {
      lng,
      south: this.unproject(0, km)[1],
      north: this.unproject(0, -km)[1],
    };
  }
}

/** Land is cut at ±180 to be stored; that cut is not a border. */
function isMapEdge(a: Position, b: Position): boolean {
  return Math.abs(a[0]!) === 180 && a[0] === b[0];
}

function collectSegments(territories: TerritoryMap, screen: LocalScreen, km: number): Segment[] {
  const box = screen.reach(km);
  const out: Segment[] = [];
  for (const [faction, territory] of Object.entries(territories)) {
    if (!territory) continue;
    for (const polygon of territory.coordinates) {
      for (const ring of polygon) {
        for (let i = 0; i + 1 < ring.length; i += 1) {
          const a = ring[i]!;
          const b = ring[i + 1]!;
          const aLat = a[1]!;
          const bLat = b[1]!;
          if (aLat < bLat ? aLat > box.north || bLat < box.south : bLat > box.north || aLat < box.south) {
            continue;
          }
          const aOff = screen.lngOffset(a[0]!);
          // Measured from `a`: wrapped on its own, an edge half a world away would span the map.
          const bOff = aOff + b[0]! - a[0]!;
          if (aOff < bOff ? aOff > box.lng || bOff < -box.lng : bOff > box.lng || aOff < -box.lng) {
            continue;
          }
          if (!isMapEdge(a, b)) out.push(screen.segment(faction, ring, i));
        }
      }
    }
  }
  return out;
}

function closestOn(s: Segment, x: number, y: number): { x: number; y: number; distance: number } {
  const dx = s.bx - s.ax;
  const dy = s.by - s.ay;
  const length2 = dx * dx + dy * dy;
  const t =
    length2 === 0 ? 0 : Math.min(1, Math.max(0, ((x - s.ax) * dx + (y - s.ay) * dy) / length2));
  const px = s.ax + t * dx;
  const py = s.ay + t * dy;
  return { x: px, y: py, distance: Math.hypot(px - x, py - y) };
}

/** Finds which faction, if any, holds the land just across a given border segment. */
class FacingIndex {
  private readonly cells = new Map<number, Segment[]>();
  private readonly size: number;

  constructor(
    segments: readonly Segment[],
    private readonly tolerance: number,
    private readonly extent: number,
  ) {
    this.size = Math.max(tolerance * 2, extent / 32);
    for (const s of segments) {
      const c1 = this.cell(Math.max(s.ax, s.bx));
      const r1 = this.cell(Math.max(s.ay, s.by));
      for (let c = this.cell(Math.min(s.ax, s.bx)); c <= c1; c += 1) {
        for (let r = this.cell(Math.min(s.ay, s.by)); r <= r1; r += 1) {
          const key = this.key(c, r);
          const list = this.cells.get(key);
          if (list) list.push(s);
          else this.cells.set(key, [s]);
        }
      }
    }
  }

  private cell(v: number): number {
    const limit = this.extent * 1.5;
    return Math.floor(Math.min(limit, Math.max(-limit, v)) / this.size);
  }

  private key(c: number, r: number): number {
    return (c + 4096) * 8192 + (r + 4096);
  }

  facing(s: Segment): FactionId | null {
    const x = (s.ax + s.bx) / 2;
    const y = (s.ay + s.by) / 2;
    let best: FactionId | null = null;
    let bestDistance = this.tolerance;
    const c1 = this.cell(x + this.tolerance);
    const r1 = this.cell(y + this.tolerance);
    for (let c = this.cell(x - this.tolerance); c <= c1; c += 1) {
      for (let r = this.cell(y - this.tolerance); r <= r1; r += 1) {
        for (const other of this.cells.get(this.key(c, r)) ?? []) {
          if (other.faction === s.faction) continue;
          const { distance } = closestOn(other, x, y);
          if (distance <= bestDistance) {
            bestDistance = distance;
            best = other.faction;
          }
        }
      }
    }
    return best;
  }
}

/**
 * Locates the front nearest to a point: a border between two factions if there is one within
 * reach, otherwise a border with neutral land or the sea.
 *
 * The direction is the weighted sum of the border's segments around that spot. Kinks cancel
 * out in such a sum, so a ragged coast still yields the direction it runs in overall.
 */
export function locateFront(
  territories: TerritoryMap,
  point: LngLat,
  searchKm: number,
): FrontSides | null {
  if (!(searchKm > 0) || !Number.isFinite(point[0]) || !Number.isFinite(point[1])) return null;
  const screen = new LocalScreen(point);
  const window = searchKm * WINDOW_SHARE;
  const tolerance = Math.max(0.01, searchKm * FACING_SHARE);
  const extent = searchKm + window + tolerance;
  const segments = collectSegments(territories, screen, extent);
  const candidates = segments
    .map((segment) => ({ segment, at: closestOn(segment, 0, 0) }))
    .filter(({ at }) => at.distance <= searchKm)
    .sort((a, b) => a.at.distance - b.at.distance);
  const nearestAny = candidates[0];
  if (!nearestAny) return null;

  const index = new FacingIndex(segments, tolerance, extent);
  const contested = candidates.find(({ segment }) => index.facing(segment) !== null);
  const { segment: start, at } = contested ?? nearestAny;

  // Walk the ring both ways from the nearest point, for as long as it stays the same front.
  const { ring, faction } = start;
  const count = ring.length - 1;
  const sigma = window / 2;
  const step = window / 6;
  const opponents = new Map<FactionId, number>();
  let vx = 0;
  let vy = 0;
  const addPiece = (ax: number, ay: number, bx: number, by: number, sign: 1 | -1) => {
    const pieces = Math.min(64, Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / step)));
    for (let i = 0; i < pieces; i += 1) {
      const t = (i + 0.5) / pieces;
      const off = Math.hypot(ax + (bx - ax) * t - at.x, ay + (by - ay) * t - at.y) / sigma;
      const weight = (sign * Math.exp(-0.5 * off * off)) / pieces;
      vx += (bx - ax) * weight;
      vy += (by - ay) * weight;
    }
  };
  for (const direction of [1, -1] as const) {
    let x = at.x;
    let y = at.y;
    let travelled = 0;
    let uncontested = 0;
    for (let n = 0; n < count; n += 1) {
      const i = (((start.index + direction * n) % count) + count) % count;
      if (isMapEdge(ring[i]!, ring[i + 1]!)) break;
      const segment = screen.segment(faction, ring, i);
      const endX = direction === 1 ? segment.bx : segment.ax;
      const endY = direction === 1 ? segment.by : segment.ay;
      const length = Math.hypot(endX - x, endY - y);
      if (contested) {
        const opponent = index.facing(segment);
        if (opponent === null) {
          uncontested += length;
          if (uncontested > window * 0.15) break;
        } else {
          uncontested = 0;
          opponents.set(opponent, (opponents.get(opponent) ?? 0) + length + 1e-9);
        }
      }
      addPiece(x, y, endX, endY, direction);
      travelled += length;
      x = endX;
      y = endY;
      if (Math.hypot(x - at.x, y - at.y) > window || travelled > window * 8) break;
    }
  }

  let length = Math.hypot(vx, vy);
  if (length < step * 0.05) {
    vx = start.bx - start.ax;
    vy = start.by - start.ay;
    length = Math.hypot(vx, vy);
    if (length === 0) return null;
  }
  vx /= length;
  vy /= length;

  let opponent: FactionId | null = null;
  let most = 0;
  for (const [id, share] of opponents) {
    if (share > most) {
      most = share;
      opponent = id;
    }
  }

  // Rings keep their land on the left, which on a y-down screen is (vy, -vx).
  const landIsRight = Math.abs(vy) > 1e-9 ? vy > 0 : -vx > 0;
  let angle = Math.atan2(vy, vx) / RAD;
  if (angle > 90) angle -= 180;
  else if (angle < -90) angle += 180;
  return {
    angle,
    nearest: screen.unproject(at.x, at.y),
    left: landIsRight ? opponent : faction,
    right: landIsRight ? faction : opponent,
    normal: landIsRight ? [vy, -vx] : [-vy, vx],
  };
}
