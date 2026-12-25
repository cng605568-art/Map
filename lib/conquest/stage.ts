import { createStore } from "zustand/vanilla";
import type { Flag, LngLat, TerritoryMap } from "@/types/war";
import type { AdvanceFilm, WarFilm } from "./types";

/** A moment of a war. */
export interface WarFrame {
  film: WarFilm;
  tick: number;
  /** The tick a moment earlier: land taken since then still glows. */
  before: number;
  units: FlagUnit[];
}

/** A unit in the field at one moment. */
export interface FlagUnit {
  flag: Flag;
  position: LngLat;
  opacity: number;
}

/** A moment of the transition from one keyframe to the next. */
export interface AdvanceFrame {
  film: AdvanceFilm;
  /** Share of the transition done, 0..1. */
  t: number;
  seconds: number;
  /** The transition before this one, whose land may still glow. */
  previous: { film: AdvanceFilm; seconds: number } | null;
}

export type ConquestFrame = WarFrame | AdvanceFrame;

interface ConquestStage {
  /** What the conquest layer draws, in place of the ordinary territory layers. */
  frame: ConquestFrame | null;
  /**
   * The territories in the store that the frame stands for. As soon as the store holds
   * others, somebody has edited the map, and the ordinary layers take over.
   */
  standsFor: TerritoryMap | null;
  /** Whether there is a layer that can draw it. */
  isReady: boolean;
}

export const conquestStage = createStore<ConquestStage>()(() => ({
  frame: null,
  standsFor: null,
  isReady: false,
}));
