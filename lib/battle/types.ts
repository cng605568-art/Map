import type { MultiPolygon, Polygon } from "geojson";
import type { WarFilm } from "@/lib/conquest/types";
import type { FightSceneId } from "@/lib/fights/scenes";
import type { Faction, Flag, Keyframe, LngLat, Scene } from "@/types/war";

/** "duel" is one country against another, "alliance" any number on each side. */
export type BattleMode = "duel" | "alliance";
export type BattleBalance = "real" | "even";
export type BattleLength = "short" | "medium" | "long";

export interface BattleCountry {
  id: string;
  name: string;
  iso2: string | null;
  geometry: Polygon | MultiPolygon;
  /** Troops it can field, estimated from population and economy. */
  troops: number;
  seat: { name: string | null; at: LngLat };
}

export interface BattleSideInput {
  id: string;
  name: string;
  fill: string;
  border: string;
  /** Strongest first: it leads the side and lends it its flag. */
  countries: BattleCountry[];
}

export interface BattleRequest {
  sides: BattleSideInput[];
  balance: BattleBalance;
  seconds: number;
  seed: number;
  /** Whole days since 1970-01-01 UTC. */
  startDay: number;
  /**
   * What the stage shows of a composed shot, in pixels of the reference stage: wide
   * for a monitor, tall for a phone held upright. Shots are framed to fit it.
   */
  frame: { width: number; height: number };
}

export type WarEventKind =
  | "start"
  | "push"
  | "landing"
  | "capital"
  | "surrender"
  | "defeat"
  | "victory";

export interface LogEntry {
  /** Where on the timeline it happens: 2.5 is halfway between keyframes 2 and 3. */
  position: number;
  date: string;
  kind: WarEventKind;
  text: string;
  flag: Flag | null;
}

export interface SideResult {
  id: string;
  casualties: number;
  /** Share of all contested land held at each keyframe, 0..1. */
  land: number[];
  surrendered: string[];
}

export interface BattleOutcome {
  winnerId: string;
  days: number;
  sides: SideResult[];
}

export interface FightParty {
  /** Index of the side. */
  side: number;
  flag: Flag;
}

/** A moment of the war that is shown up close. */
export interface FightCue {
  /** Where on the timeline the map stops for it. */
  position: number;
  scene: FightSceneId;
  /** The winner of a scene comes from the left, or when mirrored from the right. */
  isMirrored: boolean;
  /** Where on the map it happens. */
  at: LngLat;
  winner: FightParty;
  loser: FightParty;
}

export interface BattleResult {
  factions: Faction[];
  scene: Scene;
  keyframes: Keyframe[];
  /** The same war without gaps, for watching it. */
  film: WarFilm;
  log: LogEntry[];
  /** In order, and never close together. */
  fights: FightCue[];
  outcome: BattleOutcome;
}
