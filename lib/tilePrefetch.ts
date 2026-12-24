import { poseToMapCamera, type MapCamera } from "@/components/map/tools/stageFraming";
import { SATELLITE_TILES } from "@/lib/constants";
import { interpolateCamera } from "@/lib/interpolate";
import { useMapStore } from "@/store/mapStore";
import { useWarStore } from "@/store/warStore";
import type { CameraPose, Keyframe } from "@/types/war";

/*
 * Playback moves the camera to places nobody has looked at yet. Fetching their
 * imagery ahead of time puts it in the browser's HTTP cache, so a recording does
 * not show the ground sharpening a second after every cut.
 */

export interface TileId {
  z: number;
  x: number;
  y: number;
}

const MAX_TILE_ZOOM = 18;
/** MapLibre draws 256 px tiles one level deeper than the map's 512 px world. */
const TILE_ZOOM_OFFSET = 1;
/** Poses sampled along each move: both ends and the middle. */
const SAMPLES = [0, 0.5, 1] as const;
/** Roughly 10 MB of imagery. A longer war sharpens as it plays, like any map. */
const MAX_TILES = 600;
const PARALLEL = 4;
const SETTLE_MS = 1500;
/** Level of the soft base layer in `mapStyle`: the whole world in 16 tiles. */
const BASE_ZOOM = 2;

/** The satellite tiles a camera needs, nearest to its centre first. */
export function tilesForCamera(camera: MapCamera, width: number, height: number): TileId[] {
  const z = Math.min(MAX_TILE_ZOOM, Math.max(0, Math.round(camera.zoom + TILE_ZOOM_OFFSET)));
  const count = 2 ** z;
  const tilePx = (512 * 2 ** camera.zoom) / count;

  const [lng, lat] = camera.center;
  const sin = Math.sin((Math.min(85, Math.max(-85, lat)) * Math.PI) / 180);
  const cx = ((lng + 180) / 360) * count;
  const cy = (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * count;

  // The box around the turned viewport, stretched for the ground a tilt reveals.
  const turn = (camera.bearing * Math.PI) / 180;
  const cos = Math.abs(Math.cos(turn));
  const sine = Math.abs(Math.sin(turn));
  const tilt = 1 / Math.cos((Math.min(60, camera.pitch) * Math.PI) / 180);
  const halfX = ((width * cos + height * sine) / 2 / tilePx) * tilt;
  const halfY = ((width * sine + height * cos) / 2 / tilePx) * tilt;

  const tiles: (TileId & { distance: number })[] = [];
  for (let y = Math.max(0, Math.floor(cy - halfY)); y <= Math.min(count - 1, cy + halfY); y++) {
    for (let x = Math.floor(cx - halfX); x <= cx + halfX; x++) {
      tiles.push({
        z,
        x: ((x % count) + count) % count,
        y,
        distance: Math.hypot(x + 0.5 - cx, y + 0.5 - cy),
      });
    }
  }
  return tiles.sort((a, b) => a.distance - b.distance).map(({ z, x, y }) => ({ z, x, y }));
}

/** Camera poses from the playhead to the end, then round to the beginning. */
export function posesAhead(keyframes: readonly Keyframe[], position: number): CameraPose[] {
  const poses: CameraPose[] = [];
  const start = Math.max(0, Math.floor(position));
  for (let n = 0; n < keyframes.length; n++) {
    const from = keyframes[(start + n) % keyframes.length];
    const to = keyframes[((start + n) % keyframes.length) + 1];
    if (!from) continue;
    if (!to) poses.push(from.camera);
    else for (const t of SAMPLES) poses.push(interpolateCamera(from.camera, to.camera, t));
  }
  return poses;
}

/** With these cached, the ground never drops out, however far the camera jumps. */
function baseTiles(): TileId[] {
  const count = 2 ** BASE_ZOOM;
  return Array.from({ length: count * count }, (_, i) => ({
    z: BASE_ZOOM,
    x: i % count,
    y: Math.floor(i / count),
  }));
}

function tileUrl({ z, x, y }: TileId): string {
  return SATELLITE_TILES.replace("{z}", String(z))
    .replace("{y}", String(y))
    .replace("{x}", String(x));
}

function wantsLessData(): boolean {
  const connection: unknown = Reflect.get(navigator, "connection");
  return (
    typeof connection === "object" &&
    connection !== null &&
    Reflect.get(connection, "saveData") === true
  );
}

/** Keeps the imagery for the timeline's camera moves warm. Returns a cleanup. */
export function startTilePrefetch(): () => void {
  if (wantsLessData()) return () => undefined;

  const done = new Set<string>();
  const abort = new AbortController();
  let queue: string[] = [];
  let active = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const pump = () => {
    while (active < PARALLEL && done.size < MAX_TILES && !abort.signal.aborted) {
      const url = queue.shift();
      if (url === undefined) return;
      if (done.has(url)) continue;
      done.add(url);
      active += 1;
      // The same Accept header as MapLibre's own request, so the cached copy matches it.
      fetch(url, {
        headers: { accept: "image/webp,*/*" },
        priority: "low",
        signal: abort.signal,
      })
        .then((response) => response.blob())
        .catch(() => undefined)
        .finally(() => {
          active -= 1;
          pump();
        });
    }
  };

  const plan = () => {
    timer = null;
    const { keyframes, playback, settings } = useWarStore.getState();
    const container = useMapStore.getState().map?.getContainer();
    if (!container || !settings.followCamera || keyframes.length < 2) {
      queue = [];
      return;
    }
    const { clientWidth, clientHeight } = container;
    const urls = new Set(baseTiles().map(tileUrl));
    for (const pose of posesAhead(keyframes, playback.position)) {
      for (const tile of tilesForCamera(poseToMapCamera(pose), clientWidth, clientHeight)) {
        urls.add(tileUrl(tile));
      }
    }
    queue = [...urls];
    pump();
  };

  const schedule = (delay: number) => {
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(plan, delay);
  };

  const unsubscribers = [
    useWarStore.subscribe((s) => s.keyframes, () => schedule(SETTLE_MS)),
    useWarStore.subscribe((s) => s.settings.followCamera, () => schedule(SETTLE_MS)),
    // Cinema mode enlarges the stage, which can need a deeper level of tiles.
    useWarStore.subscribe((s) => s.cinema, () => schedule(200)),
    useWarStore.subscribe(
      (s) => s.playback.status,
      (status) => {
        if (status === "playing") schedule(0);
      },
    ),
    useMapStore.subscribe((s, previous) => {
      if (s.map !== previous.map) schedule(SETTLE_MS);
    }),
  ];
  schedule(SETTLE_MS);

  return () => {
    abort.abort();
    if (timer !== null) clearTimeout(timer);
    for (const unsubscribe of unsubscribers) unsubscribe();
  };
}
