import type { Map as MapLibreMap } from "maplibre-gl";
import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { getStageZoomOffset } from "@/components/map/tools/stageFraming";
import { COUNTER_SIZE_CSS, STAMP_SIZE_CSS, zoomFactor } from "./markerMath";

/**
 * Feeds shared sizing to every marker through custom properties on MapLibre's
 * canvas container, so zooming does not re-render sixty components.
 */
export function useMarkerStage(map: MapLibreMap, inert: boolean): void {
  useLayoutEffect(() => {
    const host = map.getCanvasContainer();
    host.classList.add("marker-host");
    host.style.setProperty("--counter-size", COUNTER_SIZE_CSS);
    host.style.setProperty("--stamp-size", STAMP_SIZE_CSS);
    const onZoom = () => {
      // The stage size is already in the unit above; leave cinema's extra zoom out.
      const zoom = map.getZoom() - getStageZoomOffset();
      host.style.setProperty("--marker-zoom", zoomFactor(zoom).toFixed(3));
    };
    onZoom();
    map.on("zoom", onZoom);
    return () => {
      map.off("zoom", onZoom);
      host.classList.remove("marker-host");
      for (const name of ["--counter-size", "--stamp-size", "--marker-zoom"]) {
        host.style.removeProperty(name);
      }
    };
  }, [map]);

  useLayoutEffect(() => {
    const host = map.getCanvasContainer();
    host.toggleAttribute("data-markers-inert", inert);
    return () => host.removeAttribute("data-markers-inert");
  }, [map, inert]);
}

/**
 * Answers "was this marker missing from the previous scene?", so entrances play
 * for new arrivals but not for everything at once when the map first opens.
 * Stable identity: it is handed to memoised views, which ask it once on mount,
 * before this hook's own effect has recorded the new scene.
 */
export function useFreshness(items: readonly { id: string }[]): (id: string) => boolean {
  const known = useRef<Set<string> | null>(null);
  useEffect(() => {
    known.current = new Set(items.map((item) => item.id));
  }, [items]);
  return useCallback((id: string) => known.current !== null && !known.current.has(id), []);
}
