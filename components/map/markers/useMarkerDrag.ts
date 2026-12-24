import type { Map as MapLibreMap, Marker } from "maplibre-gl";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import { patchMarker, screenToLngLat, type MarkerTarget } from "./markerActions";
import { createLiveEdit } from "./useLiveEdit";

const DRAG_THRESHOLD_PX = 4;
/** Arrow presses closer together than this are one undo step. */
const NUDGE_PAUSE_MS = 900;

const ARROWS: Record<string, readonly [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

interface Grab {
  pointerId: number;
  startX: number;
  startY: number;
  /** Pointer minus marker centre, so the marker does not jump to the cursor. */
  offsetX: number;
  offsetY: number;
  moved: boolean;
}

interface MarkerDrag {
  dragging: boolean;
  /** True when the click that follows a drag should be ignored. Reading resets it. */
  consumeDrag(): boolean;
  /** Returns true when the key was a nudge. */
  nudge(event: ReactKeyboardEvent): boolean;
  handlers: {
    onPointerDown(event: ReactPointerEvent<HTMLElement>): void;
    onPointerMove(event: ReactPointerEvent<HTMLElement>): void;
    onPointerUp(event: ReactPointerEvent<HTMLElement>): void;
    onPointerCancel(event: ReactPointerEvent<HTMLElement>): void;
  };
}

/**
 * Drags with pointer capture instead of MapLibre's `draggable`, which listens for
 * the map's own mousedown and would therefore let the brush paint underneath.
 * The store is written once, on release: Escape can abandon a drag without a trace.
 */
export function useMarkerDrag(
  map: MapLibreMap,
  marker: RefObject<Marker | null>,
  target: MarkerTarget,
  enabled: boolean,
): MarkerDrag {
  const { type, id } = target;
  const grab = useRef<Grab | null>(null);
  const origin = useRef<[number, number] | null>(null);
  const justDragged = useRef(false);
  const lastNudge = useRef(0);
  const [nudgeEdit] = useState(createLiveEdit);
  const [dragging, setDragging] = useState(false);

  const abandon = useCallback(() => {
    if (origin.current) marker.current?.setLngLat(origin.current);
    if (grab.current?.moved) justDragged.current = true;
    grab.current = null;
    origin.current = null;
    setDragging(false);
  }, [marker]);

  // Undo, playback or cinema mode may arrive mid-drag.
  useEffect(() => {
    if (!enabled) abandon();
  }, [enabled, abandon]);

  useEffect(() => {
    if (!dragging) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopImmediatePropagation();
      abandon();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [dragging, abandon]);

  const local = (event: ReactPointerEvent) => {
    const box = map.getCanvasContainer().getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };

  return {
    dragging,
    consumeDrag: () => {
      const dragged = justDragged.current;
      justDragged.current = false;
      return dragged;
    },
    nudge: (event) => {
      const direction = ARROWS[event.key];
      const current = marker.current?.getLngLat();
      if (!enabled || !direction || !current) return false;
      // Without this the map would pan under the marker as well.
      event.stopPropagation();
      event.preventDefault();
      const step = event.shiftKey ? 10 : 1;
      const at = map.project(current);
      const position = screenToLngLat(map, at.x + direction[0] * step, at.y + direction[1] * step);
      if (event.timeStamp - lastNudge.current > NUDGE_PAUSE_MS) nudgeEdit.begin();
      lastNudge.current = event.timeStamp;
      nudgeEdit.apply(() => patchMarker({ type, id }, { position }, true));
      return true;
    },
    handlers: {
      onPointerDown: (event) => {
        const current = marker.current?.getLngLat();
        if (!enabled || event.button !== 0 || !event.isPrimary || !current) return;
        const at = map.project(current);
        const { x, y } = local(event);
        justDragged.current = false;
        origin.current = [current.lng, current.lat];
        grab.current = {
          pointerId: event.pointerId,
          startX: x,
          startY: y,
          offsetX: x - at.x,
          offsetY: y - at.y,
          moved: false,
        };
        event.currentTarget.setPointerCapture(event.pointerId);
      },
      onPointerMove: (event) => {
        const held = grab.current;
        if (!held || held.pointerId !== event.pointerId) return;
        const { x, y } = local(event);
        if (!held.moved) {
          if (Math.hypot(x - held.startX, y - held.startY) < DRAG_THRESHOLD_PX) return;
          held.moved = true;
          setDragging(true);
          // So that arrows can fine-tune the drop, and Delete can undo a mistake.
          event.currentTarget.focus({ preventScroll: true });
        }
        marker.current?.setLngLat(map.unproject([x - held.offsetX, y - held.offsetY]));
      },
      onPointerUp: (event) => {
        const held = grab.current;
        if (!held || held.pointerId !== event.pointerId) return;
        const dropped = marker.current?.getLngLat().wrap();
        grab.current = null;
        origin.current = null;
        if (!held.moved || !dropped) return;
        justDragged.current = true;
        setDragging(false);
        patchMarker({ type, id }, { position: [dropped.lng, dropped.lat] });
      },
      onPointerCancel: abandon,
    },
  };
}
