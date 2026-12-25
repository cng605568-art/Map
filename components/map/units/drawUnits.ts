import type { Map as MapLibreMap } from "maplibre-gl";
import { isBehindGlobe } from "@/components/map/tools/spaceBackdrop";
import { getStageZoomOffset } from "@/components/map/tools/stageFraming";
import type { FlagUnit } from "@/lib/conquest/stage";
import type { Flag, LngLat, ProjectionMode } from "@/types/war";
import { counterSizePx } from "../markers/markerMath";

/* The armies along the fronts: small flags, drawn the same way on the page and in videos. */

/** Size of a flag, in ems of a counter, and the least it may be to be told apart. */
const WIDTH_EM = 0.52;
const LEAST_WIDTH_PX = 9;
const ASPECT = 0.6;
/** A dark edge, as a share of the width. It keeps light flags off light ground. */
const RIM = 0.055;

/** Pixels across a flag that is kept ready to draw: more than one ever takes on a screen. */
const SPRITE_WIDTH = 96;
const NO_FLAG = "#3a4350";

export type FlagPicture = CanvasImageSource & { width: number; height: number };

/** A flag cut to size with its edge, so that drawing hundreds of them costs next to nothing. */
export function paintSprite(picture: FlagPicture | null): HTMLCanvasElement {
  const rim = Math.ceil(SPRITE_WIDTH * RIM);
  const height = Math.round(SPRITE_WIDTH * ASPECT);
  const canvas = document.createElement("canvas");
  canvas.width = SPRITE_WIDTH + rim * 2;
  canvas.height = height + rim * 2;
  const pen = canvas.getContext("2d");
  if (!pen) return canvas;
  pen.fillStyle = "rgb(6 8 11 / 88%)";
  pen.fillRect(0, 0, canvas.width, canvas.height);
  if (picture && picture.width > 0) {
    // As `object-fit: cover` does.
    const scale = Math.max(SPRITE_WIDTH / picture.width, height / picture.height);
    const [w, h] = [SPRITE_WIDTH / scale, height / scale];
    const [left, top] = [(picture.width - w) / 2, (picture.height - h) / 2];
    pen.imageSmoothingQuality = "high";
    pen.drawImage(picture, left, top, w, h, rim, rim, SPRITE_WIDTH, height);
  } else {
    pen.fillStyle = NO_FLAG;
    pen.fillRect(rim, rim, SPRITE_WIDTH, height);
  }
  return canvas;
}

/** Where a place is on the stage in CSS px, or null when it is round the back of the globe. */
export function locate(
  map: MapLibreMap,
  projection: ProjectionMode,
  place: LngLat,
): { x: number; y: number } | null {
  if (projection === "globe" && isBehindGlobe(map, place)) return null;
  // The copy of the world that is in view, for wars across the date line.
  const turn = Math.round((map.getCenter().lng - place[0]) / 360) * 360;
  return map.project([place[0] + turn, place[1]]);
}

/** Draws on a canvas that is measured in CSS px of the stage. */
export function drawUnits(
  pen: CanvasRenderingContext2D,
  map: MapLibreMap,
  projection: ProjectionMode,
  units: readonly FlagUnit[],
  spriteOf: (flag: Flag) => HTMLCanvasElement | null,
): void {
  const { clientWidth, clientHeight } = map.getContainer();
  const em = counterSizePx(clientWidth, clientHeight, map.getZoom() - getStageZoomOffset());
  const width = Math.max(LEAST_WIDTH_PX, em * WIDTH_EM) * (1 + RIM * 2);
  pen.imageSmoothingEnabled = true;
  pen.imageSmoothingQuality = "high";
  const placed = units.flatMap(({ flag, position, opacity }) => {
    const at = locate(map, projection, position);
    const isInView =
      at !== null &&
      at.x > -width &&
      at.y > -width &&
      at.x < clientWidth + width &&
      at.y < clientHeight + width;
    return isInView ? [{ flag, opacity, x: at.x, y: at.y }] : [];
  });
  // Those further down stand in front.
  placed.sort((a, b) => a.y - b.y);
  for (const { flag, opacity, x, y } of placed) {
    const sprite = spriteOf(flag);
    if (!sprite) continue;
    const height = (width * sprite.height) / sprite.width;
    pen.globalAlpha = opacity;
    pen.drawImage(sprite, x - width / 2, y - height / 2, width, height);
  }
  pen.globalAlpha = 1;
}
