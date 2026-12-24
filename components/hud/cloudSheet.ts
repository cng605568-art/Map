import type { LngLat, Map as MapLibreMap } from "maplibre-gl";
import { DEFAULT_CAMERA } from "@/lib/constants";
import { clamp } from "@/lib/utils";
import type { ProjectionMode } from "@/types/war";

/* How the clouds hang over the map, for the page and for the frames of a video alike. */

/** Clouds sit above the ground, so they travel a touch further than it does. */
const PARALLAX = 1.12;
/** Share of the map's zoom that clouds follow; less than 1 reads as altitude. */
const ZOOM_FOLLOW = 0.6;
export const MIN_SHEET_SCALE = 0.7;
const MAX_SHEET_SCALE = 2.4;
const DRIFT_PX_PER_SECOND = 5;
const FADE_START_ZOOM = 5.6;
const FADE_END_ZOOM = 6.9;

function fade(value: number, from: number, to: number): number {
  const t = clamp((value - from) / (to - from), 0, 1);
  return t * t * (3 - 2 * t);
}

export function cloudOpacity(
  map: MapLibreMap,
  projection: ProjectionMode,
  halfDiagonal: number,
): number {
  const zoom = map.getZoom();
  const near = 1 - fade(zoom, FADE_START_ZOOM, FADE_END_ZOOM);
  if (projection === "mercator") return near;
  // A flat cloud sheet must not hang in space once the edge of the globe shows,
  // which happens zoomed out or tilted towards the horizon.
  const latitude = clamp(map.getCenter().lat, -80, 80) * (Math.PI / 180);
  const globeRadius = (512 * 2 ** zoom) / (2 * Math.PI * Math.cos(latitude));
  const level = 1 - fade(map.getPitch(), 15, 32);
  return near * level * fade(globeRadius / halfDiagonal, 0.95, 1.35);
}

export function cloudScale(map: MapLibreMap): number {
  const steps = (map.getZoom() - DEFAULT_CAMERA.zoom) * ZOOM_FOLLOW;
  return clamp(2 ** steps, MIN_SHEET_SCALE, MAX_SHEET_SCALE);
}

/** Edge of one cloud tile on a stage of this size. Rounded, so that it rarely changes. */
export function cloudTileSize(width: number, height: number): number {
  return Math.round(clamp(Math.max(width, height) * 0.8, 900, 2600) / 128) * 128;
}

/** The point of the sheet under the middle of the map, as the map moves and the wind blows. */
export class CloudDrift {
  x = 0;
  y = 0;
  private previous: LngLat;

  constructor(private readonly map: MapLibreMap) {
    this.previous = map.getCenter();
  }

  /** Keeps up with the map. Without parallax the clouds stick to the ground. */
  follow(hasParallax = true): void {
    const { map } = this;
    const center = map.getCenter();
    const before = map.project(this.previous);
    const now = map.project(center);
    this.previous = center;
    const follow = (hasParallax ? PARALLAX : 1) / cloudScale(map);
    const dx = (before.x - now.x) * follow;
    const dy = (before.y - now.y) * follow;
    // Points behind the globe do not project to anything usable.
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
    const angle = map.getBearing() * (Math.PI / 180);
    this.x -= dx * Math.cos(angle) - dy * Math.sin(angle);
    this.y -= dx * Math.sin(angle) + dy * Math.cos(angle);
  }

  blow(seconds: number): void {
    this.x -= DRIFT_PX_PER_SECOND * seconds;
  }
}
