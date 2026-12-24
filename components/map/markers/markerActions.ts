import type { Map as MapLibreMap } from "maplibre-gl";
import { create } from "zustand";
import { useWarStore } from "@/store/warStore";
import type { LngLat, Selection } from "@/types/war";

export type MarkerTarget = NonNullable<Selection>;

interface MarkerPatch {
  position?: LngLat;
  rotation?: number;
  scale?: number;
}

/** The edits counters and stamps have in common. */
export function patchMarker(target: MarkerTarget, patch: MarkerPatch, live = false): void {
  const store = useWarStore.getState();
  if (target.type === "troop") store.updateTroop(target.id, patch, live);
  else store.updateStamp(target.id, patch, live);
}

export function screenToLngLat(map: MapLibreMap, x: number, y: number): LngLat {
  const { lng, lat } = map.unproject([x, y]).wrap();
  return [lng, lat];
}

/** Drops the copy just below the original and selects it. */
export function duplicateMarker(map: MapLibreMap, target: MarkerTarget): void {
  const store = useWarStore.getState();
  const beside = (position: LngLat, distance: number): LngLat => {
    const at = map.project(position);
    return screenToLngLat(map, at.x + distance * 0.4, at.y + distance);
  };
  if (target.type === "troop") {
    const source = store.scene.troops.find((t) => t.id === target.id);
    if (!source) return;
    const { id: _id, ...rest } = source;
    const [copy] = store.addTroops([{ ...rest, position: beside(source.position, 40) }]);
    if (copy) store.select({ type: "troop", id: copy });
    return;
  }
  const source = store.scene.stamps.find((s) => s.id === target.id);
  if (!source) return;
  const { id: _id, ...rest } = source;
  const copy = store.addStamp({ ...rest, position: beside(source.position, 44) });
  store.select({ type: "stamp", id: copy });
}

/**
 * Opening the popover must not always steal focus: a plain click leaves it on the
 * marker, so arrows nudge and Delete deletes. A new counter, Enter or a double
 * click asks for the first field instead, by leaving a request here.
 */
interface FocusRequest {
  markerId: string | null;
  request(markerId: string): void;
  clear(): void;
}

export const useFocusRequest = create<FocusRequest>()((set) => ({
  markerId: null,
  request: (markerId) => set({ markerId }),
  clear: () => set({ markerId: null }),
}));
