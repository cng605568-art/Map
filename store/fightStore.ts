import { create } from "zustand";
import type { FightCue } from "@/lib/battle/types";
import type { BoutKind, Corner } from "@/lib/fights/bout";
import type { Progress } from "@/lib/video/record";
import type { Flag } from "@/types/war";
import { type BattleVideo, SIDE_COLORS } from "./battleStore";

/** "off" means that another mode is on. */
export type FightPhase = "off" | "setup" | "playing" | "result" | "filming";

export interface Fighter {
  id: string;
  name: string;
  flag: Flag;
}

/** The last bout that was started. */
export interface Bout {
  kind: BoutKind;
  fighters: readonly [Fighter, Fighter];
  winner: Corner;
  cues: FightCue[];
}

export interface FightState {
  phase: FightPhase;
  /** Country ids, left and right. */
  countries: readonly [string | null, string | null];
  /** The corner that the next country picked goes to. */
  slot: Corner;
  kind: BoutKind;
  winner: "random" | Corner;
  bout: Bout | null;
  /** The fight that is on. */
  round: number;
  isPaused: boolean;
  error: string | null;
  /** While `phase` is "filming". */
  progress: Progress | null;
  video: BattleVideo | null;
  videoError: string | null;
}

/** Each corner has its colour, for flags that have no picture. */
export const CORNERS = [SIDE_COLORS[0]!, SIDE_COLORS[1]!] as const;

export const useFightStore = create<FightState>()(() => ({
  phase: "off",
  countries: [null, null],
  slot: 0,
  kind: "all",
  winner: "random",
  bout: null,
  round: 0,
  isPaused: false,
  error: null,
  progress: null,
  video: null,
  videoError: null,
}));

export const selectInFight = (s: FightState): boolean => s.phase !== "off";
