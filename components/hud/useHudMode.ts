import { selectInBattle, useBattleStore } from "@/store/battleStore";
import { useWarStore } from "@/store/warStore";

/** True while HUD values may be edited: never in cinema mode, during playback or in a battle. */
export function useHudEditable(): boolean {
  const inBattle = useBattleStore(selectInBattle);
  const isIdle = useWarStore((s) => !s.cinema && s.playback.status !== "playing");
  return isIdle && !inBattle;
}

/** Spread onto a HUD root so an ongoing brush stroke passes under its buttons. */
export function usePaintingAttribute(): { "data-painting"?: true } {
  const painting = useWarStore((s) => s.isPainting);
  return painting ? { "data-painting": true } : {};
}
