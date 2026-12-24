import { leadFactionId } from "@/store/warStore";
import type { Faction, Flag, Keyframe, Scene } from "@/types/war";
import { clamp } from "@/lib/utils";

/* What the casualties panel holds and how large it may be, for the page and for a video. */

/** "8,888,888": roomy enough that the panel rarely has to grow at all. */
const MIN_DIGITS = 7;
/** Heights in HUD units (see hud.css), used to shrink rows that would leave the stage. */
const ROW_UNITS = 63;
const SUB_FLAG_LINE_UNITS = 31;
const SUB_FLAGS_PER_LINE = 9;
/** Everything around the rows: the panel's own padding, its title, the stage's edge. */
const FRAME_UNITS = 90;
/** Share of the stage the panel may take, so it never reaches the credit line. */
const STAGE_SHARE = 0.87;
const MIN_DENSITY = 0.4;

export function digitCount(casualties: Scene["casualties"]): number {
  let max = 0;
  for (const value of Object.values(casualties)) max = Math.max(max, value);
  return String(Math.round(max)).length;
}

export function widestKeyframe(keyframes: readonly Keyframe[]): number {
  return keyframes.reduce((max, k) => Math.max(max, digitCount(k.scene.casualties)), MIN_DIGITS);
}

export interface SubFlag {
  key: string;
  flag: Flag;
  fallbackColor?: string;
}

/** Allies first, then vassals; a country listed as both is shown once. */
export function collectSubFlags(allies: readonly Flag[], vassals: readonly Faction[]): SubFlag[] {
  const result = new Map<string, SubFlag>();
  const add = (flag: Flag, ownKey: string, fallbackColor?: string) => {
    const key = flag.src ?? flag.code ?? ownKey;
    if (!result.has(key)) result.set(key, { key, flag, fallbackColor });
  };
  for (const flag of allies) add(flag, flag.id);
  for (const vassal of vassals) add(vassal.flag, vassal.id, vassal.fill);
  return [...result.values()];
}

export interface LeadGroup {
  lead: Faction;
  vassals: Faction[];
}

export function leadGroups(factions: readonly Faction[]): LeadGroup[] {
  return factions
    .filter((f) => f.hudVisible && leadFactionId(factions, f.id) === f.id)
    .map((lead) => ({
      lead,
      vassals: factions.filter(
        (f) => f.id !== lead.id && leadFactionId(factions, f.id) === lead.id,
      ),
    }));
}

/** Height of the rows at full size, in HUD units. */
export function rowUnits(rows: readonly LeadGroup[], allies: Scene["allies"]): number {
  let units = 0;
  for (const { lead, vassals } of rows) {
    const flags = (allies[lead.id]?.length ?? 0) + vassals.length;
    units += ROW_UNITS + Math.ceil(flags / SUB_FLAGS_PER_LINE) * SUB_FLAG_LINE_UNITS;
  }
  return units;
}

/** Height the rows may use on a stage of this height, both in HUD units. */
export function roomForRows(stageUnits: number): number {
  return Math.round(stageUnits * STAGE_SHARE - FRAME_UNITS);
}

/** How far the rows have to shrink to fit. */
export function densityOf(room: number, units: number): number {
  return clamp(room / units, MIN_DENSITY, 1);
}

/** Flags in each line, so that two lines come out even instead of leaving a stray one. */
export function flagsPerLine(count: number): number {
  return Math.ceil(count / Math.ceil(count / SUB_FLAGS_PER_LINE));
}
