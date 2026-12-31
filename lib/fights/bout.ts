import type { FightCue, FightParty } from "@/lib/battle/types";
import { fightSeconds, type FightSceneId } from "./scenes";

/* A bout is what Fight mode shows: a few fights between two countries, without a map. */

export type BoutKind = "all" | "soldiers" | "tanks" | "bombing";
/** The country on the left of the setup, or the one on the right. */
export type Corner = 0 | 1;

export function boutScenes(kind: BoutKind, random: () => number = Math.random): FightSceneId[] {
  const foot: FightSceneId[] = random() < 0.5 ? ["assault", "defence"] : ["defence", "assault"];
  if (kind === "soldiers") return foot;
  if (kind === "tanks") return ["duel"];
  if (kind === "bombing") return ["bombing"];
  // The long one has the tanks and the bombers in it, so it comes last.
  return [...foot, "finale"];
}

/** The winner wins every round. Each country stays in its corner whoever wins. */
export function boutCues(
  scenes: readonly FightSceneId[],
  parties: readonly [FightParty, FightParty],
  winner: Corner,
): FightCue[] {
  const loser: Corner = winner === 0 ? 1 : 0;
  return scenes.map((scene, i) => ({
    position: i,
    scene,
    // The winner of a scene comes from the left unless it is mirrored.
    isMirrored: winner === 1,
    // There is no map to be anywhere on.
    at: [0, 0],
    winner: parties[winner],
    loser: parties[loser],
  }));
}

export const ROUND_NAMES: Record<FightSceneId, string> = {
  assault: "Assault",
  defence: "Defence",
  duel: "Tanks",
  bombing: "Bombing run",
  finale: "Final push",
};

/* The video of a bout: a title, the fights one after the other, and who won. */

export const INTRO_SECONDS = 2;
export const OUTRO_SECONDS = 3;

export interface BoutStop {
  cue: FightCue;
  from: number;
  to: number;
}

export function boutSchedule(cues: readonly FightCue[]): {
  stops: BoutStop[];
  seconds: number;
} {
  let from = INTRO_SECONDS;
  const stops = cues.map((cue) => {
    const stop = { cue, from, to: from + fightSeconds(cue.scene) };
    from = stop.to;
    return stop;
  });
  return { stops, seconds: from + OUTRO_SECONDS };
}
