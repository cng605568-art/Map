import { useEffect } from "react";
import { useWarStore } from "@/store/warStore";

/** Keeps a phone's screen from dimming in the middle of a time-lapse or a recording. */
export function useWakeLock(): void {
  const wanted = useWarStore((s) => s.cinema || s.playback.status === "playing");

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
