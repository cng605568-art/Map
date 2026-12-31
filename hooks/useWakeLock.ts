import { useEffect } from "react";
import { useBattleStore } from "@/store/battleStore";
import { useFightStore } from "@/store/fightStore";
import { useWarStore } from "@/store/warStore";

/** Keeps a phone's screen from dimming in the middle of a time-lapse or a recording. */
export function useWakeLock(): void {
  const isFilming = useBattleStore((s) => s.phase === "filming");
  const isWatched = useWarStore((s) => s.cinema || s.playback.status === "playing");
  const isFighting = useFightStore(
    (s) => s.phase === "filming" || (s.phase === "playing" && !s.isPaused),
  );
  const wanted = isFilming || isWatched || isFighting;

  useEffect(() => {
    // Missing in older browsers and on plain http.
    if (!wanted || !("wakeLock" in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let isOver = false;
    const hold = () => {
      if (document.visibilityState !== "visible") return;
      navigator.wakeLock.request("screen").then(
        (sentinel) => {
          if (isOver) void sentinel.release();
          else lock = sentinel;
        },
        // Refused on low battery: the screen then dims as usual.
        () => undefined,
      );
    };
    hold();
    // The browser drops the lock whenever the page is hidden.
    document.addEventListener("visibilitychange", hold);
    return () => {
      isOver = true;
      document.removeEventListener("visibilitychange", hold);
      void lock?.release();
    };
  }, [wanted]);
}
