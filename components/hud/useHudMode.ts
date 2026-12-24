import { useWarStore } from "@/store/warStore";

/** True while HUD values may be edited: never in cinema mode or during playback. */
export function useHudEditable(): boolean {
  return useWarStore((s) => !s.cinema && s.playback.status !== "playing");
}

/** Spread onto a HUD root so an ongoing brush stroke passes under its buttons. */
export function usePaintingAttribute(): { "data-painting"?: true } {
  const painting = useWarStore((s) => s.isPainting);
  return painting ? { "data-painting": true } : {};
}
