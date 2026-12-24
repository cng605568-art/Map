import type { Map as MapLibreMap } from "maplibre-gl";
import { useWarStore } from "@/store/warStore";
import type { CameraPose } from "@/types/war";

/**
 * The stage that stored poses are written for: the editor in a 1600 x 900 window.
 * Every other stage, be it cinema mode, a laptop or a phone, zooms by as much as
 * it is larger or smaller, so a shot frames the same land wherever it is opened.
 */
export const REFERENCE_STAGE = { width: 1264, height: 716 };
/** Furthest a pose may zoom out. */
const MIN_POSE_ZOOM = 1;

/**
 * Event data for a flight to the pose in the store. MapLibre aims such a flight at
 * a pixel, which a resize on the way leaves beside the new centre.
 */
export const TO_STORED_POSE = { toStoredPose: true };

let zoomOffset = 0;
let refit: (() => void) | null = null;
/** Set while a resize moves the camera: the shot is still the same one. */
let reframing = false;

function offsetFor({ clientWidth, clientHeight }: HTMLElement): number {
  // Not laid out yet: anything but a finite number would break the map for good.
  if (clientWidth === 0 || clientHeight === 0) return zoomOffset;
  // The tighter axis decides, so nothing in the composed framing is cropped.
  return Math.log2(
    Math.min(clientWidth / REFERENCE_STAGE.width, clientHeight / REFERENCE_STAGE.height),
  );
}

/** Zoom to add to a stored `CameraPose` before handing it to the map. */
export function getStageZoomOffset(): number {
  return zoomOffset;
}

/** Takes in a new size of the stage right now, where the browser would first draw a frame. */
export function refitStage(): void {
  refit?.();
}

/** What a stage of this size shows of a composed shot, in pixels of the reference stage. */
export function framedArea(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(width / REFERENCE_STAGE.width, height / REFERENCE_STAGE.height);
  return { width: width / scale, height: height / scale };
}

/** True while the map moves only because its stage changed size. */
export function isReframing(): boolean {
  return reframing;
}

export interface MapCamera {
  center: [number, number];
  zoom: number;
  bearing: number;
  pitch: number;
}

/** Stored pose -> options for `map.jumpTo` / `easeTo` / `flyTo`. */
export function poseToMapCamera(pose: CameraPose): MapCamera {
  return { ...pose, zoom: pose.zoom + zoomOffset };
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** The map's current camera as a storable pose. */
export function readPose(map: MapLibreMap): CameraPose {
  const center = map.getCenter().wrap();
  return {
    center: [round(center.lng, 6), round(center.lat, 6)],
    zoom: round(map.getZoom() - zoomOffset, 4),
    bearing: round(map.getBearing(), 2),
    pitch: round(map.getPitch(), 2),
  };
}

/** Measures the stage and returns the camera options to create its map with. */
export function firstCamera(
  container: HTMLElement,
  pose: CameraPose,
): MapCamera & { minZoom: number } {
  zoomOffset = offsetFor(container);
  return { ...poseToMapCamera(pose), minZoom: MIN_POSE_ZOOM + zoomOffset };
}

/** Keeps canvas size and framing right as the stage resizes. */
export function attachStageFraming(map: MapLibreMap, container: HTMLElement): () => void {
  /** The stage was resized during a camera move, which has to finish first. */
  let pending = false;

  const reframe = (pose: CameraPose) => {
    const next = offsetFor(container);
    pending = false;
    if (next === zoomOffset) return;
    zoomOffset = next;
    map.setMinZoom(MIN_POSE_ZOOM + next);
    map.jumpTo(poseToMapCamera(pose));
  };

  const quietly = (move: () => void) => {
    reframing = true;
    try {
      move();
    } finally {
      reframing = false;
    }
  };

  const onResize = () => {
    if (container.clientWidth === 0 || container.clientHeight === 0) return;
    const { camera, playback } = useWarStore.getState();
    // The stored pose is exact, where a small map may have had to shift or zoom in
    // to stay filled. Only playback moves the map without storing where it is.
    const pose = playback.status === "playing" ? readPose(map) : camera;
    quietly(() => {
      if (map.isMoving()) pending = true;
      map.resize();
      if (!pending) reframe(pose);
    });
    // Resizing clears the canvas; drawing now avoids a blank frame in a recording.
    map.redraw();
  };

  const onMoveEnd = (event: object) => {
    if (!pending || reframing) return;
    const landed = "toStoredPose" in event ? useWarStore.getState().camera : readPose(map);
    quietly(() => reframe(landed));
  };

  const observer = new ResizeObserver(onResize);
  observer.observe(container);
  map.on("moveend", onMoveEnd);
  refit = onResize;
  return () => {
    refit = null;
    observer.disconnect();
    map.off("moveend", onMoveEnd);
    zoomOffset = 0;
  };
}
