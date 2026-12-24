"use client";

import type { MultiPolygon } from "geojson";
import { useEffect, useState } from "react";
import { areaKm2 } from "@/lib/geoOperations";
import { useWarStore } from "@/store/warStore";
import type { FactionId, TerritoryMap } from "@/types/war";

/** Territories are replaced, never mutated, so the geometry object is the cache key. */
const measured = new WeakMap<MultiPolygon, number>();

function measure(territories: TerritoryMap): Record<FactionId, number> {
  const areas: Record<FactionId, number> = {};
  for (const [id, territory] of Object.entries(territories)) {
    if (!territory) continue;
    let km2 = measured.get(territory);
    if (km2 === undefined) {
      km2 = areaKm2(territory);
      measured.set(territory, km2);
    }
    areas[id] = km2;
  }
  return areas;
}

const IDLE_DELAY_MS = 40;
/** While painting or playing, fronts change every frame but a readout only needs to keep up. */
const BUSY_DELAY_MS = 500;

/** Land held per faction in km², refreshed at most twice a second while busy. */
export function useTerritoryAreas(): Record<FactionId, number> {
  const [areas, setAreas] = useState(() => measure(useWarStore.getState().scene.territories));

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      if (timer !== undefined) return;
      const { isPainting, playback } = useWarStore.getState();
      const busy = isPainting || playback.status === "playing";
      timer = setTimeout(
        () => {
          timer = undefined;
          setAreas(measure(useWarStore.getState().scene.territories));
        },
        busy ? BUSY_DELAY_MS : IDLE_DELAY_MS,
      );
    };
    const unsubscribe = useWarStore.subscribe((s) => s.scene.territories, schedule);
    // Catches a change that landed between the first render and this effect.
    schedule();
    return () => {
      unsubscribe();
      clearTimeout(timer);
    };
  }, []);

  return areas;
}

const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumSignificantDigits: 3 });

/** 357022 -> "357K km²" */
export function formatArea(km2: number): string {
  return km2 < 0.5 ? "No land" : `${compact.format(km2)} km²`;
}
