import { create } from "zustand";
import type { CountryStats } from "@/lib/battle/roster";
import type { BattleOrder } from "@/lib/battle/fight";
import type { BattleBalance, BattleLength, BattleMode, BattleResult } from "@/lib/battle/types";
import type { VideoFps, VideoOptions } from "@/lib/video/format";
import type { Progress } from "@/lib/video/record";

/** "off" is the editor; everything else is Battle mode. */
export type BattlePhase = "off" | "setup" | "fighting" | "watching" | "filming" | "result";

/** A finished video of the battle in `result`. */
export interface BattleVideo {
  url: string;
  /** A still, as a data URL. */
  poster: string;
  fileName: string;
  bytes: number;
  seconds: number;
  width: number;
  height: number;
  options: VideoOptions;
}

export interface BattleSideSetup {
  /** Also the faction id. */
  id: string;
  name: string;
  /** Turns false once somebody has typed a name of their own. */
  isDefaultName: boolean;
  fill: string;
  border: string;
  countryIds: string[];
}

export interface BattleState {
  phase: BattlePhase;
  mode: BattleMode;
  sides: BattleSideSetup[];
  /** The side that the next country picked goes to. */
  activeSide: number;
  balance: BattleBalance;
  length: BattleLength;
  stats: CountryStats | null;
  result: BattleResult | null;
  /** What `result` was made from, to fight the same battle again for another picture. */
  order: BattleOrder | null;
  /** Zooms into the fighting at the big moments. */
  showFights: boolean;
  /** Lets them be heard, live and in videos. Change it with `setFightSound`. */
  fightSound: boolean;
  /** Makes a video as soon as the battle is decided, instead of only showing it. */
  autoVideo: boolean;
  videoOptions: VideoOptions;
  /** While `phase` is "filming". */
  progress: Progress | null;
  video: BattleVideo | null;
  videoError: string | null;
  error: string | null;
}

export const SIDE_COLORS: readonly { name: string; fill: string; border: string }[] = [
  { name: "Red Alliance", fill: "#dc2626", border: "#ff4d4d" },
  { name: "Blue Alliance", fill: "#0284c7", border: "#38bdf8" },
  { name: "Green Alliance", fill: "#16a34a", border: "#4ade80" },
  { name: "Purple Alliance", fill: "#7e22ce", border: "#c084fc" },
  { name: "Orange Alliance", fill: "#ea580c", border: "#fb923c" },
  { name: "Yellow Alliance", fill: "#ca8a04", border: "#fde047" },
];

export const MAX_SIDES = SIDE_COLORS.length;

export function newSide(index: number): BattleSideSetup {
  const color = SIDE_COLORS[index % SIDE_COLORS.length] ?? {
    name: "Alliance",
    fill: "#475569",
    border: "#cbd5e1",
  };
  return { id: `side-${index}`, isDefaultName: true, countryIds: [], ...color };
}

/** Twice the frames take twice as long to make, which on a phone is long. */
function startingFps(): VideoFps {
  const isTouch = typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches;
  return isTouch ? 30 : 60;
}

const SOUND_KEY = "frontline-fight-sound";

function readFightSound(): boolean {
  try {
    return localStorage.getItem(SOUND_KEY) !== "off";
  } catch {
    return true;
  }
}

/** Setup and progress of a battle. The battle itself lives in the project store, as keyframes. */
export const useBattleStore = create<BattleState>()(() => ({
  phase: "off",
  mode: "duel",
  sides: [newSide(0), newSide(1)],
  activeSide: 0,
  balance: "real",
  length: "medium",
  stats: null,
  result: null,
  order: null,
  showFights: true,
  fightSound: readFightSound(),
  autoVideo: false,
  videoOptions: { quality: "1080p", fps: startingFps() },
  progress: null,
  video: null,
  videoError: null,
  error: null,
}));

/** Belongs to the device, like its volume, so it is kept in this browser. */
export function setFightSound(on: boolean): void {
  useBattleStore.setState({ fightSound: on });
  try {
    localStorage.setItem(SOUND_KEY, on ? "on" : "off");
  } catch {
    // Private browsing: the choice lasts as long as the tab.
  }
}

export const selectInBattle = (s: BattleState): boolean => s.phase !== "off";
