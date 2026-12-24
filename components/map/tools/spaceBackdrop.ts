import type { Map as MapLibreMap } from "maplibre-gl";
import type { LngLat } from "@/types/war";

const TILE = 1024;
const STAR_COUNT = 700;

/** Deterministic, so the sky is the same in every take of a recording. */
function randomSequence(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 16807) % 2147483647;
    return state / 2147483647;
  };
}

function paintStars(): HTMLCanvasElement | null {
  const canvas = document.createElement("canvas");
  canvas.width = TILE;
  canvas.height = TILE;
  const context = canvas.getContext("2d");
  if (!context) return null;
  const random = randomSequence(20391);
  for (let i = 0; i < STAR_COUNT; i += 1) {
    const x = random() * TILE;
    const y = random() * TILE;
    // Mostly faint: a cubed random leaves only a handful of bright stars.
    const brightness = random() ** 3;
    const radius = 0.35 + brightness * 0.95;
    const warmth = random();
    const color = warmth > 0.82 ? "255 226 196" : warmth < 0.3 ? "188 210 255" : "255 255 255";
    context.fillStyle = `rgb(${color} / ${0.22 + brightness * 0.75})`;
    context.beginPath();
    context.arc(x, y, radius, 0, Math.PI * 2);
    context.fill();
  }
  return canvas;
}

/** The halo disc as styled in map.css: half its width, and the globe's share of that. */
const DISC_HALF = 500;
const RIM_SHARE = 0.8475;

interface GlobeView {
  /** Distance from the eye to the picture plane, in px. */
  eye: number;
  /** How far below the middle of the picture the globe's centre lies, in radians. */
  tilt: number;
  /** Half the angle that the globe takes up. */
  spread: number;
  /** Whether any space is left in the picture. */
  spaceVisible: boolean;
}

function viewOfGlobe(map: MapLibreMap): GlobeView {
  const { clientWidth, clientHeight } = map.getContainer();
  const lat = (map.getCenter().lat * Math.PI) / 180;
  const pitch = (map.getPitch() * Math.PI) / 180;
  const surface = (512 * 2 ** map.getZoom()) / (2 * Math.PI) / Math.cos(lat);
  const eye = clientHeight / 2 / Math.tan((map.getVerticalFieldOfView() * Math.PI) / 360);
  const down = surface * Math.sin(pitch);
  const away = eye + surface * Math.cos(pitch);
  const tilt = Math.atan2(down, away);
  const spread = Math.asin(surface / Math.hypot(down, away));
  // The upper corners look furthest past the globe.
  const corner = Math.hypot(clientWidth / 2, clientHeight / 2, eye);
  const toCorner = (eye * Math.cos(tilt) - (clientHeight / 2) * Math.sin(tilt)) / corner;
  return { eye, tilt, spread, spaceVisible: toCorner < Math.cos(spread) };
}

/** The air around the rim: distance from the centre as a share of the globe's radius. */
const AIR: readonly [at: number, color: string][] = [
  [0.995, "rgb(120 190 255 / 56%)"],
  [1.012, "rgb(78 150 242 / 34%)"],
  [1.035, "rgb(56 122 222 / 19%)"],
  [1.08, "rgb(42 98 196 / 8%)"],
  [1 / RIM_SHARE, "rgb(42 98 196 / 0%)"],
];

/**
 * The same sky for a frame of a video, on a canvas measured in pixels of the map. Only
 * for a camera that looks straight down, as it does all through a battle.
 */
export function createSpacePainter(): (context: CanvasRenderingContext2D, map: MapLibreMap) => void {
  const stars = paintStars();
  return (context, map) => {
    const { clientWidth: width, clientHeight: height } = map.getContainer();
    context.fillStyle = "#02040a";
    context.fillRect(0, 0, width, height);
    const { eye, spread, spaceVisible } = viewOfGlobe(map);
    if (!spaceVisible) return;
    const { lng, lat } = map.getCenter();
    const pattern = stars && context.createPattern(stars, "repeat");
    if (pattern) {
      pattern.setTransform(new DOMMatrix([1, 0, 0, 1, (-lng / 360) * TILE, (lat / 360) * TILE]));
      context.fillStyle = pattern;
      context.fillRect(0, 0, width, height);
    }
    const radius = eye * Math.tan(spread);
    const air = context.createRadialGradient(
      width / 2,
      height / 2,
      0,
      width / 2,
      height / 2,
      radius / RIM_SHARE,
    );
    for (const [at, color] of AIR) air.addColorStop(Math.min(1, at * RIM_SHARE), color);
    context.fillStyle = air;
    context.fillRect(0, 0, width, height);
  };
}

/** Whether a place is on the far side of the globe, for a camera that looks straight down. */
export function isBehindGlobe(map: MapLibreMap, [lng, lat]: LngLat): boolean {
  const center = map.getCenter();
  const rad = Math.PI / 180;
  const cosine =
    Math.sin(center.lat * rad) * Math.sin(lat * rad) +
    Math.cos(center.lat * rad) * Math.cos(lat * rad) * Math.cos((lng - center.lng) * rad);
  return cosine < Math.sin(viewOfGlobe(map).spread);
}

/**
 * Fills the element behind the globe with a halo of atmosphere and with stars
 * that drift as the planet turns. One full turn moves the pattern by exactly one
 * tile, so it never jumps when the longitude wraps.
 */
export function attachSpaceBackdrop(map: MapLibreMap, element: HTMLElement): () => void {
  const stars = paintStars();
  if (stars) element.style.backgroundImage = `url(${stars.toDataURL("image/png")})`;
  const halo = document.createElement("div");
  halo.className = "war-map__halo";
  element.append(halo);

  const update = () => {
    const { lng, lat } = map.getCenter();
    const { eye, tilt, spread, spaceVisible } = viewOfGlobe(map);
    halo.style.display = spaceVisible ? "" : "none";
    if (!spaceVisible) return;
    element.style.backgroundPosition = `${(-lng / 360) * TILE}px ${(lat / 360) * TILE}px`;
    element.style.perspective = `${eye.toFixed(1)}px`;
    // Turned about the eye, the disc stays square to the line of sight.
    halo.style.transformOrigin = `50% 50% ${eye.toFixed(1)}px`;
    const scale = (eye * Math.tan(spread)) / (DISC_HALF * RIM_SHARE);
    halo.style.transform = `rotateX(${tilt.toFixed(5)}rad) scale(${scale.toFixed(4)})`;
  };
  update();
  map.on("move", update);
  map.on("resize", update);
  return () => {
    map.off("move", update);
    map.off("resize", update);
    halo.remove();
    element.style.backgroundImage = "";
    element.style.perspective = "";
  };
}
