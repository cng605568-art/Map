import { clamp, formatCount } from "@/lib/utils";

/*
 * Counters scale with the stage, so a clip looks the same at any window size.
 * CSS and the pair placement below must agree on the size, so both read these.
 */
const COUNTER_MIN_PX = 15;
const COUNTER_MAX_PX = 88;
/** Percent of the stage's shorter side. */
const COUNTER_CQMIN = 3.5;
const STAMP_MIN_PX = 26;
const STAMP_MAX_PX = 132;
const STAMP_CQMIN = 5.2;

export const COUNTER_SIZE_CSS = `clamp(${COUNTER_MIN_PX}px, ${COUNTER_CQMIN}cqmin, ${COUNTER_MAX_PX}px)`;
export const STAMP_SIZE_CSS = `clamp(${STAMP_MIN_PX}px, ${STAMP_CQMIN}cqmin, ${STAMP_MAX_PX}px)`;

const REFERENCE_ZOOM = 4.1;

/**
 * Follows the map's own doubling only faintly: 1 at the default camera. Zooming
 * out shrinks a little faster, or a whole-globe shot would be all numbers.
 */
export function zoomFactor(zoom: number): number {
  const steps = zoom - REFERENCE_ZOOM;
  return clamp(2 ** (steps * (steps < 0 ? 0.28 : 0.18)), 0.55, 1.55);
}

export function counterSizePx(stageWidth: number, stageHeight: number, zoom: number): number {
  const relative = (Math.min(stageWidth, stageHeight) * COUNTER_CQMIN) / 100;
  return clamp(relative, COUNTER_MIN_PX, COUNTER_MAX_PX) * zoomFactor(zoom);
}

export function stampSizePx(stageWidth: number, stageHeight: number, zoom: number): number {
  const relative = (Math.min(stageWidth, stageHeight) * STAMP_CQMIN) / 100;
  return clamp(relative, STAMP_MIN_PX, STAMP_MAX_PX) * zoomFactor(zoom);
}

const DIGIT_EM = 0.62;
const COMMA_EM = 0.3;
const CAP_HEIGHT_EM = 0.7;
const FRONT_GAP_EM = 0.55;

/** Approximate advance of a formatted count set in the counter face. */
export function counterWidthEm(value: number): number {
  let width = 0;
  for (const character of formatCount(value)) width += character === "," ? COMMA_EM : DIGIT_EM;
  return width;
}

/**
 * How far from the front a counter's centre must sit so that no part of the
 * number touches the line. When the number runs parallel to the front only its
 * height matters; when the ±60° limit stops it short, its length starts to count.
 */
export function frontOffsetEm(
  value: number,
  rotation: number,
  normal: readonly [number, number],
  /** Clear ground between the front and the number. */
  gap = FRONT_GAP_EM,
): number {
  const radians = (rotation * Math.PI) / 180;
  const along = Math.abs(normal[0] * Math.cos(radians) + normal[1] * Math.sin(radians));
  const across = Math.sqrt(Math.max(0, 1 - along * along));
  return (counterWidthEm(value) / 2) * along + (CAP_HEIGHT_EM / 2) * across + gap;
}

/** Wraps to -180..180. */
export function normalizeDegrees(degrees: number): number {
  const wrapped = ((((degrees + 180) % 360) + 360) % 360) - 180;
  return wrapped === -180 ? 180 : wrapped;
}
