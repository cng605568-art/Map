import type { Map as MapLibreMap } from "maplibre-gl";
import { create } from "zustand";

/** "auto" lowers the resolution only when the map cannot keep up. */
export type Graphics = "auto" | "sharp" | "fast";

const STORAGE_KEY = "frontline-graphics";
/** Phones have 3x screens and small GPUs; past 2x nobody sees the difference on a map. */
const TOUCH_MAX_RATIO = 2;
const FAST_RATIO = 1;
/** Resolutions to fall back to, best first. Below the last one the imagery turns to mush. */
const STEPS = [2, 1.5, 1.25, 1] as const;
/** A lower resolution has to make frames this much shorter, or it is not worth its blur. */
const WORTH_IT = 0.88;
/** Slower than about 32 frames a second, for this many frames in a row, is a struggle. */
const SLOW_FRAME_MS = 31;
const PATIENCE_FRAMES = 40;
/** Longer pauses mean that nothing was moving, not that a frame took this long. */
const IDLE_MS = 240;
/** Frames ignored after a change: resizing the canvas is slow in itself. */
const SETTLE_FRAMES = 12;

interface GraphicsState {
  graphics: Graphics;
  /** Set while a video is made, which needs a picture of an exact size. */
  fixedRatio: number | null;
  setGraphics(graphics: Graphics): void;
}

function readChoice(): Graphics {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return stored === "sharp" || stored === "fast" ? stored : "auto";
  } catch {
    return "auto";
  }
}

/** Belongs to the device, not to the project, so it is kept in this browser. */
export const useGraphics = create<GraphicsState>()((set) => ({
  graphics: typeof window === "undefined" ? "auto" : readChoice(),
  fixedRatio: null,
  setGraphics: (graphics) => {
    set({ graphics });
    try {
      localStorage.setItem(STORAGE_KEY, graphics);
    } catch {
      // Private browsing: the choice lasts as long as the tab.
    }
  },
}));

function isTouchDevice(): boolean {
  return window.matchMedia("(pointer: coarse)").matches;
}

/** Resolution to start with, in canvas pixels per CSS pixel. */
export function startingRatio(graphics: Graphics): number {
  const screen = window.devicePixelRatio || 1;
  if (graphics === "fast") return Math.min(screen, FAST_RATIO);
  return isTouchDevice() ? Math.min(screen, TOUCH_MAX_RATIO) : screen;
}

/** Watches how long frames take while the map is moving, and eases off when it stutters. */
export function attachRenderQuality(map: MapLibreMap): () => void {
  let ratio = startingRatio(useGraphics.getState().graphics);
  let last = 0;
  let average = 16;
  let slow = 0;
  let skip = SETTLE_FRAMES;
  /** The step before this one, until it is clear whether leaving it was worth it. */
  let trial: { ratio: number; average: number; frames: number } | null = null;
  /** Set once resolution turns out not to be what slows this device down. */
  let isFutile = false;

  const apply = (next: number) => {
    ratio = next;
    slow = 0;
    skip = SETTLE_FRAMES;
    if (map.getPixelRatio() !== next) map.setPixelRatio(next);
  };

  const onRender = () => {
    const now = performance.now();
    const took = now - last;
    last = now;
    const { graphics, fixedRatio } = useGraphics.getState();
    if (isFutile || graphics !== "auto" || fixedRatio !== null || took > IDLE_MS) return;
    if (skip > 0) {
      skip -= 1;
      return;
    }
    average += (took - average) * 0.12;
    if (trial) {
      trial.frames += 1;
      if (trial.frames < PATIENCE_FRAMES) return;
      const before = trial;
      trial = null;
      if (average > before.average * WORTH_IT) {
        isFutile = true;
        apply(before.ratio);
        return;
      }
    }
    slow = average > SLOW_FRAME_MS ? slow + 1 : 0;
    if (slow < PATIENCE_FRAMES) return;
    const next = STEPS.find((step) => step < ratio - 0.01);
    if (next === undefined) {
      slow = 0;
      return;
    }
    trial = { ratio, average, frames: 0 };
    apply(next);
  };

  apply(ratio);
  map.on("render", onRender);
  const unsubscribe = useGraphics.subscribe(({ graphics, fixedRatio }) => {
    trial = null;
    isFutile = false;
    average = 16;
    apply(fixedRatio ?? startingRatio(graphics));
  });
  return () => {
    map.off("render", onRender);
    unsubscribe();
  };
}
