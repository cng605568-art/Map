import type { Map as MapLibreMap } from "maplibre-gl";
import type { Position } from "geojson";
import { useWarStore } from "@/store/warStore";
import type { StrokeOptions } from "@/types/war";
import { clamp } from "@/lib/utils";
import { isTypingTarget, pointToLngLat, wrapLongitude } from "./screenGeo";
import { StrokeQueue } from "./strokeQueue";
import { useToolStore } from "./toolStore";

/** A touch paints after this long or this far, leaving time for a second finger to land. */
const TOUCH_HOLD_MS = 90;
const TOUCH_SLOP_PX = 5;

function currentOptions(invert: boolean): StrokeOptions {
  const { brush, activeFactionId } = useWarStore.getState();
  const erase = (brush.mode === "erase") !== invert;
  return {
    factionId: erase ? null : activeFactionId,
    radiusKm: brush.radiusKm,
    landOnly: brush.landOnly,
  };
}

export function attachBrushTool(map: MapLibreMap): () => void {
  const canvas = map.getCanvas();
  const queue = new StrokeQueue();
  const touches = new Set<number>();
  /** The pointer that is painting, or about to. */
  let painter: number | null = null;
  /** A touch that has not yet decided between painting and a pinch. */
  let armed: { point: Position; x: number; y: number; timer: number } | null = null;
  let shift = false;
  let overStage = false;
  /** Held down to drag the map instead of painting. */
  let space = false;

  /** Lends the drag to MapLibre: the map moves and the brush ring steps aside. */
  const setNavigating = (navigating: boolean) => {
    if (navigating) map.dragPan.enable();
    else map.dragPan.disable();
    useToolStore.getState().setGrabbing(navigating);
  };

  const locate = (event: MouseEvent): Position | null => {
    const rect = canvas.getBoundingClientRect();
    // A drag that leaves the stage follows its edge instead of painting unseen land.
    const x = clamp(event.clientX - rect.left, 0, rect.width);
    const y = clamp(event.clientY - rect.top, 0, rect.height);
    const location = pointToLngLat(map, x, y);
    return location && [wrapLongitude(location[0]), location[1]];
  };

  const startStroke = (point: Position) => {
    const { playback, setPlayback } = useWarStore.getState();
    if (playback.status === "playing") setPlayback({ status: "paused" });
    queue.begin(currentOptions(shift), point);
  };

  const fireArmed = () => {
    if (!armed) return;
    window.clearTimeout(armed.timer);
    startStroke(armed.point);
    armed = null;
  };

  const disarm = () => {
    if (armed) window.clearTimeout(armed.timer);
    armed = null;
  };

  const finish = () => {
    disarm();
    painter = null;
    queue.end();
  };

  const onPointerDown = (event: PointerEvent) => {
    if (event.target !== canvas) return;
    shift = event.shiftKey;
    if (event.pointerType === "touch") {
      touches.add(event.pointerId);
      if (touches.size > 1) {
        // Two fingers navigate. Panning is enabled before MapLibre sees this touch.
        finish();
        setNavigating(true);
        return;
      }
    }
    // Ctrl + drag and the other buttons belong to MapLibre's rotate and to panning.
    if (event.button !== 0 || event.ctrlKey || space || painter !== null) return;
    const point = locate(event);
    if (!point) return;
    painter = event.pointerId;
    canvas.setPointerCapture(event.pointerId);
    if (event.pointerType === "touch") {
      armed = {
        point,
        x: event.clientX,
        y: event.clientY,
        timer: window.setTimeout(fireArmed, TOUCH_HOLD_MS),
      };
    } else {
      startStroke(point);
    }
  };

  const onPointerMove = (event: PointerEvent) => {
    overStage = true;
    if (event.pointerId !== painter) return;
    shift = event.shiftKey;
    if (armed) {
      if (Math.hypot(event.clientX - armed.x, event.clientY - armed.y) < TOUCH_SLOP_PX) return;
      fireArmed();
    }
    // Every sample between two frames, so fast sweeps stay curved. Older Safari and
    // pages served over plain http, as to a phone on the local network, have none.
    const samples = event.getCoalescedEvents?.() ?? [];
    const points: Position[] = [];
    for (const sample of samples.length > 0 ? samples : [event]) {
      const point = locate(sample);
      if (point) points.push(point);
    }
    queue.extend(currentOptions(shift), points);
  };

  const onPointerEnd = (event: PointerEvent) => {
    touches.delete(event.pointerId);
    if (event.pointerId === painter) {
      if (event.type === "pointerup") fireArmed();
      finish();
    }
    if (event.pointerType === "touch" && touches.size === 0 && !space) setNavigating(false);
  };

  // Space + drag pans. A short tap stays play/pause, which the shortcuts handle.
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Shift") shift = true;
    if (event.code !== "Space" || space || !overStage || painter !== null) return;
    if (event.ctrlKey || event.metaKey || event.altKey || isTypingTarget(event.target)) return;
    // A button reached with Tab keeps Space for itself.
    if (event.target instanceof Element && event.target.closest("button:focus-visible")) return;
    event.preventDefault();
    space = true;
    setNavigating(true);
  };

  const onKeyUp = (event: KeyboardEvent) => {
    if (event.key === "Shift") shift = false;
    if (event.code !== "Space" || !space) return;
    space = false;
    setNavigating(false);
  };

  const onLeave = () => {
    overStage = false;
  };

  const onBlur = () => {
    finish();
    touches.clear();
    shift = false;
    space = false;
    setNavigating(false);
  };

  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerup", onPointerEnd);
  canvas.addEventListener("pointercancel", onPointerEnd);
  canvas.addEventListener("lostpointercapture", onPointerEnd);
  canvas.addEventListener("pointerleave", onLeave);
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keyup", onKeyUp);
  window.addEventListener("blur", onBlur);
  setNavigating(false);
  // With one finger painting, two are for panning: moving them up must not tilt the map.
  map.touchPitch.disable();

  return () => {
    onBlur();
    canvas.removeEventListener("pointerdown", onPointerDown);
    canvas.removeEventListener("pointermove", onPointerMove);
    canvas.removeEventListener("pointerup", onPointerEnd);
    canvas.removeEventListener("pointercancel", onPointerEnd);
    canvas.removeEventListener("lostpointercapture", onPointerEnd);
    canvas.removeEventListener("pointerleave", onLeave);
    window.removeEventListener("keydown", onKeyDown);
    window.removeEventListener("keyup", onKeyUp);
    window.removeEventListener("blur", onBlur);
    map.dragPan.enable();
    map.touchPitch.enable();
  };
}
