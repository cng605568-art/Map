import { Marker, type Map as MapLibreMap } from "maplibre-gl";
import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { LngLat } from "@/types/war";

/** Presses that must never reach the brush, the country picker or map panning. */
const SWALLOWED = ["pointerdown", "mousedown", "touchstart", "click", "dblclick", "contextmenu"];
const swallow = (event: Event) => event.stopPropagation();

interface MapMarker {
  /** Portal target. Lives as long as the component. */
  element: HTMLDivElement;
  marker: RefObject<Marker | null>;
  /** False until the element is on the map and can be measured. */
  attached: boolean;
}

/**
 * Owns exactly one MapLibre Marker for the life of the component. Moves are pushed
 * into it imperatively, so playback never re-creates it.
 */
export function useMapMarker(map: MapLibreMap, position: LngLat, zIndex: number): MapMarker {
  const [element] = useState(() => {
    const div = document.createElement("div");
    div.className = "war-marker";
    return div;
  });
  const marker = useRef<Marker | null>(null);
  const [attached, setAttached] = useState(false);
  const [lng, lat] = position;
  const initial = useRef<LngLat>(position);

  useLayoutEffect(() => {
    const instance = new Marker({
      element,
      anchor: "center",
      rotationAlignment: "viewport",
      pitchAlignment: "viewport",
      opacityWhenCovered: "0",
      // Whole-pixel snapping would show as jitter on slow time-lapse moves.
      subpixelPositioning: true,
    })
      .setLngLat(initial.current)
      .addTo(map);
    marker.current = instance;
    setAttached(true);
    for (const type of SWALLOWED) element.addEventListener(type, swallow);
    return () => {
      for (const type of SWALLOWED) element.removeEventListener(type, swallow);
      marker.current = null;
      instance.remove();
    };
  }, [map, element]);

  useLayoutEffect(() => {
    initial.current = [lng, lat];
    marker.current?.setLngLat([lng, lat]);
  }, [lng, lat]);

  useLayoutEffect(() => {
    element.style.zIndex = String(zIndex);
  }, [element, zIndex]);

  return { element, marker, attached };
}
