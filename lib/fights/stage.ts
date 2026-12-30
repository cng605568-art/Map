import { createStore } from "zustand/vanilla";
import type { FightCue } from "@/lib/battle/types";

/** The fight on screen, for the page. The picture itself never goes through React. */
export interface FightStage {
  cue: FightCue | null;
  /** Where the picture goes. Set by the component that shows it. */
  host: HTMLElement | null;
}

export const fightStage = createStore<FightStage>()(() => ({ cue: null, host: null }));
