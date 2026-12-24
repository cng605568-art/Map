import type { Map as MapLibreMap } from "maplibre-gl";
import type { LngLat } from "@/types/war";

/** Largest gap, in px, allowed between a point and its round trip through the map. */
const ROUND_TRIP_TOLERANCE = 2;

export function isGlobe(map: MapLibreMap): boolean {
  return map.getProjection()?.type === "globe";
}

/**
 * The location drawn at a stage pixel, or null for the space around the globe.
 * MapLibre answers with the nearest horizon point there, which would paint land
 * the pointer is not on.
 */
export function pointToLngLat(map: MapLibreMap, x: number, y: number): LngLat | null {
  const location = map.unproject([x, y]);
  if (!Number.isFinite(location.lng) || !Number.isFinite(location.lat)) return null;
  if (isGlobe(map)) {
    const back = map.project(location);
    if (Math.hypot(back.x - x, back.y - y) > ROUND_TRIP_TOLERANCE) return null;
  }
  return [location.lng, location.lat];
}

/** Whether a location faces the camera. Always true on the flat map. */
export function isFacingCamera(map: MapLibreMap, location: LngLat, x: number, y: number): boolean {
  if (!isGlobe(map)) return true;
  const seen = map.unproject([x, y]);
  const lat = (location[1] * Math.PI) / 180;
  const dLat = seen.lat - location[1];
  const dLng = ((((seen.lng - location[0] + 180) % 360) + 360) % 360) - 180;
  return Math.hypot(dLat, dLng * Math.cos(lat)) < 1;
}

export function wrapLongitude(lng: number): number {
  return ((((lng + 180) % 360) + 360) % 360) - 180;
}

/** Inputs without text entry, where Space is still free after using them. */
const TEXT_ENTRY =
  "textarea, select, [role='dialog'], input:not([type='range'], [type='checkbox'], [type='radio'], [type='color'], [type='button'], [type='file'])";

/** True when a key press belongs to a text field or an open dialog. */
export function isTypingTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement && (target.isContentEditable || target.closest(TEXT_ENTRY) !== null)
  );
}
