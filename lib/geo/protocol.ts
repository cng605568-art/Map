import type { AdvanceFilm } from "@/lib/conquest/types";
import type { FactionId, StrokeOptions } from "@/types/war";
import type { PackedPolygons } from "./transfer";

/** Land the engine must take over before a job because it holds something else. */
export interface BasePatch {
  id: FactionId;
  /** Null when the faction holds nothing. */
  land: PackedPolygons | null;
  /** Made by the engine itself, so it needs no repair. */
  trusted: boolean;
}

/** Territory states that share geometry objects, sent without repeating any of them. */
export interface PackedStates {
  shapes: PackedPolygons[];
  /** Per state: index into `shapes`, or null for no land. */
  states: Record<FactionId, number | null>[];
}

/** Where a faction's land in an in-between state comes from. */
export type MorphShape = number | "from" | "to" | null;

export type EngineRequest =
  | { type: "land"; land: PackedPolygons }
  | { type: "begin"; job: number; base: BasePatch[]; options: StrokeOptions }
  /** Interleaved lng, lat. Answered by exactly one `update`. */
  | { type: "paint"; job: number; points: Float64Array<ArrayBuffer>; last: boolean }
  | {
      type: "assign";
      job: number;
      base: BasePatch[];
      factionId: FactionId | null;
      area: PackedPolygons;
    }
  /** `ends` holds two states: from and to. */
  | { type: "transition"; job: number; ends: PackedStates; steps: number };

export type EngineReply =
  | {
      type: "update";
      job: number;
      changed: { id: FactionId; land: PackedPolygons | null }[];
      gainedKm2: number;
      lostKm2: Record<FactionId, number>;
    }
  | {
      type: "transition";
      job: number;
      shapes: PackedPolygons[];
      states: Record<FactionId, MorphShape>[];
      film: AdvanceFilm | null;
    }
  | { type: "failed"; job: number; message: string };
