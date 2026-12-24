import { type Map as MapLibreMap, restoreNow } from "maplibre-gl";
import { refitStage } from "@/components/map/tools/stageFraming";
import { useGraphics } from "@/lib/renderQuality";
import { FILM_STAGE } from "./format";

/** Rounding down must not cost the picture a line. */
const CRUMB = 1e-6;

/**
 * Gives the map the size and the sharpness that a video of this width needs, whatever the
 * window looks like. Returns a function that hands it back.
 */
export function borrowStage(map: MapLibreMap, width: number): () => void {
  const container = map.getContainer();
  const before = container.getAttribute("style");
  container.style.inset = "0 auto auto 0";
  container.style.width = `${FILM_STAGE.width}px`;
  container.style.height = `${FILM_STAGE.height}px`;
  // Out of sight, so that nobody spends time on showing it. It is drawn all the same.
  container.style.visibility = "hidden";
  container.inert = true;
  refitStage();
  useGraphics.setState({ fixedRatio: width / FILM_STAGE.width + CRUMB });
  // Every picture is asked for by hand. Those that the map draws by itself are in nobody's way,
  // but they take as long as the ones that count.
  map.triggerRepaint = () => undefined;
  let isReturned = false;
  return () => {
    if (isReturned) return;
    isReturned = true;
    // The recorder stops the clock that the map animates by.
    restoreNow();
    Reflect.deleteProperty(map, "triggerRepaint");
    if (before === null) container.removeAttribute("style");
    else container.setAttribute("style", before);
    container.inert = false;
    useGraphics.setState({ fixedRatio: null });
    refitStage();
    map.triggerRepaint();
  };
}
