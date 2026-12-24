import type { Map as MapLibreMap } from "maplibre-gl";
import { useCallback, useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useFocusRequest } from "./markerActions";

interface MarkerPopoverProps {
  map: MapLibreMap;
  markerId: string;
  markerElement: HTMLElement;
  label: string;
  /** Out of the way while the marker itself is being dragged or turned. */
  hidden: boolean;
  onClose(): void;
  children: ReactNode;
}

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const GAP = 14;
const EDGE = 8;

function overlaps(a: Box, b: Box): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

/** The marker as drawn, turned and with its rotate handle, in viewport pixels. */
function occupiedBox(markerElement: HTMLElement): Box {
  const box: Box = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  for (const part of markerElement.querySelectorAll(".marker-body, .marker-turn")) {
    const rect = part.getBoundingClientRect();
    box.left = Math.min(box.left, rect.left);
    box.top = Math.min(box.top, rect.top);
    box.right = Math.max(box.right, rect.right);
    box.bottom = Math.max(box.bottom, rect.bottom);
  }
  return {
    left: box.left - GAP,
    top: box.top - GAP,
    right: box.right + GAP,
    bottom: box.bottom + GAP,
  };
}

/**
 * Follows its marker while the map moves. Once placed it keeps the same offset
 * for as long as that offset works, so a slider never slides away from the
 * pointer that is dragging it.
 */
export function MarkerPopover({
  map,
  markerId,
  markerElement,
  label,
  hidden,
  onClose,
  children,
}: MarkerPopoverProps) {
  const panel = useRef<HTMLDivElement>(null);
  const offset = useRef<{ x: number; y: number } | null>(null);
  const pressed = useRef(false);
  const suspended = useRef(false);
  const container = map.getContainer().closest<HTMLElement>(".app-frame") ?? document.body;

  const place = useCallback(() => {
    const node = panel.current;
    if (!node) return;
    const stage = map.getContainer().getBoundingClientRect();
    const anchor = markerElement.getBoundingClientRect();
    const x = anchor.left + anchor.width / 2;
    const y = anchor.top + anchor.height / 2;

    const offStage = x < stage.left || x > stage.right || y < stage.top || y > stage.bottom;
    const covered = markerElement.classList.contains("maplibregl-marker-covered");
    node.toggleAttribute("data-away", offStage || covered);
    if (offStage || covered) return;

    const width = node.offsetWidth;
    const height = node.offsetHeight;
    const bounds: Box = {
      left: Math.max(stage.left, 0) + EDGE,
      top: Math.max(stage.top, 0) + EDGE,
      right: Math.min(stage.right, window.innerWidth) - EDGE,
      bottom: Math.min(stage.bottom, window.innerHeight) - EDGE,
    };
    const clampX = (left: number) =>
      Math.max(bounds.left, Math.min(left, bounds.right - width));
    const clampY = (top: number) => Math.max(bounds.top, Math.min(top, bounds.bottom - height));
    const occupied = occupiedBox(markerElement);
    const works = (left: number, top: number) =>
      left >= bounds.left &&
      top >= bounds.top &&
      left + width <= bounds.right &&
      top + height <= bounds.bottom &&
      !overlaps({ left, top, right: left + width, bottom: top + height }, occupied);

    let left = x + (offset.current?.x ?? 0);
    let top = y + (offset.current?.y ?? 0);
    const keep = offset.current !== null && (pressed.current || works(left, top));
    if (!keep) {
      const middle = clampY(y - height / 2);
      const centre = clampX(x - width / 2);
      const candidates: readonly (readonly [number, number])[] = [
        [occupied.right, middle],
        [occupied.left - width, middle],
        [centre, occupied.bottom],
        [centre, occupied.top - height],
      ];
      const fit = candidates.find(([l, t]) => works(l, t));
      // Too small a stage to clear the marker: sit in the emptier half.
      left = fit?.[0] ?? centre;
      top = fit?.[1] ?? (y < (bounds.top + bounds.bottom) / 2 ? clampY(bounds.bottom) : bounds.top);
      offset.current = { x: left - x, y: top - y };
    }
    node.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
  }, [map, markerElement]);

  // The marker may have moved, turned or grown with any render.
  useLayoutEffect(() => {
    suspended.current = hidden;
    if (!hidden) place();
  });

  useLayoutEffect(() => {
    const observer = new ResizeObserver(place);
    if (panel.current) observer.observe(panel.current);
    observer.observe(map.getContainer());
    map.on("move", place);
    map.on("moveend", place);
    return () => {
      observer.disconnect();
      map.off("move", place);
      map.off("moveend", place);
    };
  }, [map, place]);

  useEffect(() => {
    const release = () => {
      if (!pressed.current) return;
      pressed.current = false;
      place();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      // While hidden for a drag, Escape belongs to the drag.
      if (event.key !== "Escape" || suspended.current) return;
      if (document.querySelector("dialog[open]")) return;
      // Inside the panel a field may want Escape first; the panel closes after it.
      if (panel.current?.contains(event.target as Node)) return;
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [onClose, place]);

  const wantsFocus = useFocusRequest((s) => s.markerId === markerId);
  useEffect(() => {
    if (!wantsFocus) return;
    const first = panel.current?.querySelector<HTMLElement>("input, button");
    first?.focus({ preventScroll: true });
    if (first instanceof HTMLInputElement && first.type === "text") first.select();
    useFocusRequest.getState().clear();
  }, [wantsFocus]);

  return createPortal(
    <div
      ref={panel}
      role="dialog"
      aria-label={label}
      data-marker-popover=""
      data-hidden={hidden || undefined}
      className="marker-popover fixed top-0 left-0 z-50 w-60 rounded-panel border border-white/15 bg-chrome-900 text-chrome-100 shadow-2xl"
      onPointerDown={() => {
        pressed.current = true;
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        onClose();
      }}
    >
      {children}
    </div>,
    container,
  );
}
