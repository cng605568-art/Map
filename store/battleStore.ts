import { create } from "zustand";
import type { CountryStats } from "@/lib/battle/roster";
import type { BattleBalance, BattleLength, BattleMode, BattleResult } from "@/lib/battle/types";

/** "off" is the editor; everything else is Battle mode. */
export type BattlePhase = "off" | "setup" | "fighting" | "watching" | "result";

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
  error: null,
}));

export const selectInBattle = (s: BattleState): boolean => s.phase !== "off";
