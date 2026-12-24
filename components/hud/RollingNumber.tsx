"use client";

import { useLayoutEffect, useRef } from "react";
import { clamp, formatCount } from "@/lib/utils";
import { useWarStore, type WarStore } from "@/store/warStore";

interface RollingNumberProps {
  /** Must be referentially stable, or the counter restarts on every render. */
  select(state: WarStore): number;
}

const ROLL_MS = 400;

/**
 * Counts towards its store value like an odometer. It bypasses React entirely:
 * painting and playback change casualties up to 60 times a second.
 */
export function RollingNumber({ select }: RollingNumberProps) {
  const ref = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let shown = select(useWarStore.getState());
    let from = shown;
    let target = shown;
    let startedAt = 0;
    let frame = 0;
    let text = "";

    const write = (value: number) => {
      shown = value;
      const next = formatCount(value);
      if (next !== text) {
        text = next;
        element.textContent = next;
      }
    };

    const step = (now: number) => {
      // The first frame's timestamp can predate the store update.
      const t = clamp((now - startedAt) / ROLL_MS, 0, 1);
      write(from + (target - from) * (1 - (1 - t) ** 3));
      frame = t < 1 ? requestAnimationFrame(step) : 0;
    };

    write(shown);
    const unsubscribe = useWarStore.subscribe(select, (value) => {
      target = value;
      // Playback and scrubbing hand over values that are already interpolated.
      const { playback, isPainting } = useWarStore.getState();
      const driven = playback.status !== "stopped" && !isPainting;
      if (driven || reducedMotion.matches) {
        cancelAnimationFrame(frame);
        frame = 0;
        write(value);
        return;
      }
      from = shown;
      startedAt = performance.now();
      if (frame === 0) frame = requestAnimationFrame(step);
    });

    return () => {
      unsubscribe();
      cancelAnimationFrame(frame);
    };
  }, [select]);

  return <span ref={ref} />;
}
