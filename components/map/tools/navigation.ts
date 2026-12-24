import type { Map as MapLibreMap } from "maplibre-gl";
import type { ToolId } from "@/types/war";

/** Middle-button drag pans under every tool, as it does in editors. */
export function attachMiddleDragPan(map: MapLibreMap): () => void {
  const canvas = map.getCanvas();
  let drag: { id: number; x: number; y: number } | null = null;

  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 1) return;
    // Stops the browser's own middle-click autoscroll.
    event.preventDefault();
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
    canvas.setPointerCapture(event.pointerId);
  };

  const onPointerMove = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.id) return;
    map.panBy([drag.x - event.clientX, drag.y - event.clientY], { animate: false });
    drag = { id: drag.id, x: event.clientX, y: event.clientY };
  };

  const onPointerEnd = (event: PointerEvent) => {
    if (drag?.id === event.pointerId) drag = null;
  };

  const onMouseDown = (event: MouseEvent) => {
    if (event.button === 1) event.preventDefault();
  };

  // Right-drag rotates, so the browser menu would only get in the way.
  const onContextMenu = (event: MouseEvent) => event.preventDefault();

  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerup", onPointerEnd);
  canvas.addEventListener("pointercancel", onPointerEnd);
  canvas.addEventListener("mousedown", onMouseDown);
  canvas.addEventListener("contextmenu", onContextMenu);
  return () => {
    canvas.removeEventListener("pointerdown", onPointerDown);
    canvas.removeEventListener("pointermove", onPointerMove);
    canvas.removeEventListener("pointerup", onPointerEnd);
    canvas.removeEventListener("pointercancel", onPointerEnd);
    canvas.removeEventListener("mousedown", onMouseDown);
    canvas.removeEventListener("contextmenu", onContextMenu);
  };
}

/** Marks the canvas while it holds focus reached with Tab, for the focus ring. */
export function attachFocusRing(map: MapLibreMap): () => void {
  const canvas = map.getCanvas();
  const onFocus = () => {
    canvas.toggleAttribute("data-key-focus", canvas.matches(":focus-visible"));
  };
  const clear = () => canvas.removeAttribute("data-key-focus");
  canvas.addEventListener("focus", onFocus);
  canvas.addEventListener("blur", clear);
  canvas.addEventListener("pointerdown", clear);
  return () => {
    canvas.removeEventListener("focus", onFocus);
    canvas.removeEventListener("blur", clear);
    canvas.removeEventListener("pointerdown", clear);
  };
}

/** Double-click and Shift + drag zoom only where clicks have no other meaning. */
export function setClickZoom(map: MapLibreMap, tool: ToolId): void {
  if (tool === "pan") {
    map.doubleClickZoom.enable();
    map.boxZoom.enable();
  } else {
    map.doubleClickZoom.disable();
    map.boxZoom.disable();
  }
}
