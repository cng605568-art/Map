import type { Position } from "geojson";
import type { CameraPose, CountryCollection, Faction, TerritoryMap } from "@/types/war";

/*
 * Keyframe thumbnails: flat silhouettes of who holds what, framed like the
 * keyframe's camera. Drawn a few milliseconds at a time in idle moments, and
 * cached by territory map so reopening the timeline costs nothing.
 */

export const THUMB_WIDTH = 96;
export const THUMB_HEIGHT = 54;

/** Poses are framed on a stage about this wide; the thumbnail shows the same land. */
const STAGE_WIDTH = 1240;
const SEA = "#17202c";
const LAND = "#303a47";
/** World units (0..1 across the globe) between kept coastline points. */
const LAND_DETAIL = 1 / 5000;
const CACHE_PER_MAP = 6;

export interface ThumbnailRequest {
  territories: TerritoryMap;
  camera: CameraPose;
  factions: readonly Faction[];
  countries: CountryCollection | null;
}

function projectX(lng: number): number {
  return lng / 360 + 0.5;
}

function projectY(lat: number): number {
  const phi = (Math.min(85.05, Math.max(-85.05, lat)) * Math.PI) / 180;
  return 0.5 - Math.log(Math.tan(Math.PI / 4 + phi / 2)) / (2 * Math.PI);
}

/** Adds a ring in world units, skipping points too close together to matter. */
function traceRing(path: Path2D, ring: Position[], detail: number): void {
  const points: number[] = [];
  let lastX = Infinity;
  let lastY = Infinity;
  for (const [lng = 0, lat = 0] of ring) {
    const x = projectX(lng);
    const y = projectY(lat);
    if (Math.abs(x - lastX) + Math.abs(y - lastY) < detail) continue;
    points.push(x, y);
    lastX = x;
    lastY = y;
  }
  if (points.length < 6) return;
  path.moveTo(points[0] ?? 0, points[1] ?? 0);
  for (let i = 2; i < points.length; i += 2) path.lineTo(points[i] ?? 0, points[i + 1] ?? 0);
  path.closePath();
}

let landSource: CountryCollection | null = null;
let landPath: Path2D | null = null;

function getLand(countries: CountryCollection): Path2D {
  if (landPath && landSource === countries) return landPath;
  const path = new Path2D();
  for (const { geometry } of countries.features) {
    const polygons =
      geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
    // Lakes and enclaves are invisible at this size.
    for (const [outer] of polygons) if (outer) traceRing(path, outer, LAND_DETAIL);
  }
  landSource = countries;
  landPath = path;
  return path;
}

function draw({ territories, camera, factions, countries }: ThumbnailRequest): HTMLCanvasElement {
  const density = Math.min(2, window.devicePixelRatio || 1);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(THUMB_WIDTH * density);
  canvas.height = Math.round(THUMB_HEIGHT * density);
  const context = canvas.getContext("2d");
  if (!context) return canvas;

  const scale = 512 * 2 ** camera.zoom * (THUMB_WIDTH / STAGE_WIDTH) * density;
  const x = projectX(camera.center[0]);
  const y = projectY(camera.center[1]);
  // Repeat the world where the frame crosses the antimeridian.
  const reach = canvas.width / scale;
  const copies = [0];
  if (x - reach < 0) copies.push(-1);
  if (x + reach > 1) copies.push(1);

  const paint = (path: Path2D, fill: string, border: string | null, rule: CanvasFillRule) => {
    for (const copy of copies) {
      context.setTransform(1, 0, 0, 1, canvas.width / 2, canvas.height / 2);
      context.rotate((-camera.bearing * Math.PI) / 180);
      context.scale(scale, scale);
      context.translate(copy - x, -y);
      context.fillStyle = fill;
      context.fill(path, rule);
      if (border === null) continue;
      context.lineWidth = density / scale;
      context.lineJoin = "round";
      context.strokeStyle = border;
      context.stroke(path);
    }
  };

  context.fillStyle = SEA;
  context.fillRect(0, 0, canvas.width, canvas.height);
  // Simplified neighbours overlap by a hair, and evenodd would cut that out.
  if (countries) paint(getLand(countries), LAND, null, "nonzero");
  for (const { id, fill, border } of factions) {
    const territory = territories[id];
    if (!territory) continue;
    const path = new Path2D();
    for (const polygon of territory.coordinates) {
      for (const ring of polygon) traceRing(path, ring, 0.6 / scale);
    }
    paint(path, fill, border, "evenodd");
  }
  return canvas;
}

/* ------------------------------------------------------------------ */
/* Cache and queue                                                     */
/* ------------------------------------------------------------------ */

const cache = new WeakMap<TerritoryMap, Map<string, HTMLCanvasElement>>();

function keyOf({ territories, camera, factions, countries }: ThumbnailRequest): string {
  const colours = factions
    .filter(({ id }) => territories[id])
    .map(({ id, fill, border }) => `${id}${fill}${border}`);
  const { center, zoom, bearing } = camera;
  return [...center, zoom, bearing, countries ? "land" : "sea", ...colours].join();
}

interface Job {
  request: ThumbnailRequest;
  done(image: HTMLCanvasElement): void;
}

const jobs = new Set<Job>();
let scheduled = false;

function runNext(): void {
  scheduled = false;
  const [job] = jobs;
  if (!job) return;
  jobs.delete(job);
  const image = draw(job.request);
  const { territories } = job.request;
  const images = cache.get(territories) ?? new Map<string, HTMLCanvasElement>();
  if (images.size >= CACHE_PER_MAP) images.clear();
  cache.set(territories, images.set(keyOf(job.request), image));
  job.done(image);
  schedule();
}

function schedule(): void {
  if (scheduled || jobs.size === 0) return;
  scheduled = true;
  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(runNext, { timeout: 400 });
  } else {
    window.setTimeout(runNext, 30);
  }
}

/** Calls back at once when cached, otherwise in an idle moment. Returns a cancel. */
export function requestThumbnail(
  request: ThumbnailRequest,
  done: (image: HTMLCanvasElement) => void,
): () => void {
  const cached = cache.get(request.territories)?.get(keyOf(request));
  if (cached) {
    done(cached);
    return () => {};
  }
  const job: Job = { request, done };
  jobs.add(job);
  schedule();
  return () => jobs.delete(job);
}
