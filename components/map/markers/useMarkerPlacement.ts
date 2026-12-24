import type { Map as MapLibreMap, MapMouseEvent } from "maplibre-gl";
import { useEffect } from "react";
import { pointToLngLat, wrapLongitude } from "@/components/map/tools/screenGeo";
import { getStageZoomOffset } from "@/components/map/tools/stageFraming";
import { MARKER_ROTATION_LIMIT } from "@/lib/constants";
import { isInsideArea } from "@/lib/countries";
import { frontlineSidesAt } from "@/lib/geoOperations";
import { clamp } from "@/lib/utils";
import { leadFactionId, useWarStore, type WarStore } from "@/store/warStore";
import type { FactionId, LngLat, TerritoryMap, TroopMarker } from "@/types/war";
import { screenToLngLat, useFocusRequest } from "./markerActions";
import { counterSizePx, frontOffsetEm } from "./markerMath";

/** A front this close to the click, on screen, is the one that was meant. */
const FRONT_REACH_PX = 120;
/** Half the distance between two counters placed away from any front. */
const LOOSE_PAIR_EM = 0.72;

/** Small enough to be straight, large enough to survive projection rounding. */
const PROBE_DEG = 0.02;

type NewTroop = Omit<TroopMarker, "id">;

function clampRotation(angle: number): number {
  return clamp(angle, -MARKER_ROTATION_LIMIT, MARKER_ROTATION_LIMIT);
}

interface ScreenFront {
  /** CSS degrees, -90..90. */
  angle: number;
  /** Unit vector in screen pixels, from the front into the `right` side. */
  normal: readonly [number, number];
  /** The point on the front nearest to the click, in stage pixels. */
  centre: { x: number; y: number };
  left: FactionId | null;
  right: FactionId | null;
}

/**
 * The front near a point, searching a constant distance on screen at any zoom.
 * The engine answers for a north-up flat map; stepping a little along its answer
 * and projecting again makes it hold for a turned, tilted or globe view too.
 */
function frontNear(
  map: MapLibreMap,
  territories: TerritoryMap,
  position: LngLat,
): ScreenFront | null {
  const at = map.project(position);
  const reach = map.unproject([at.x + FRONT_REACH_PX, at.y]);
  const searchKm = map.unproject([at.x, at.y]).distanceTo(reach) / 1000;
  const front = frontlineSidesAt(territories, position, searchKm);
  if (!front) return null;

  const [lng, lat] = front.nearest;
  const centre = map.project(front.nearest);
  const shrink = Math.cos((lat * Math.PI) / 180);
  const step = (x: number, y: number) => {
    const moved = map.project([lng + x * PROBE_DEG, lat - y * PROBE_DEG * shrink]);
    return { x: moved.x - centre.x, y: moved.y - centre.y };
  };
  const radians = (front.angle * Math.PI) / 180;
  const along = step(Math.cos(radians), Math.sin(radians));
  const inward = step(front.normal[0], front.normal[1]);
  const length = Math.hypot(along.x, along.y) || 1;
  const across = { x: -along.y / length, y: along.x / length };
  const side = across.x * inward.x + across.y * inward.y < 0 ? -1 : 1;
  const heading = (Math.atan2(along.y, along.x) * 180) / Math.PI;
  return {
    angle: heading > 90 ? heading - 180 : heading < -90 ? heading + 180 : heading,
    normal: [across.x * side, across.y * side],
    centre,
    left: front.left,
    right: front.right,
  };
}

/** Keyframes may still hold land of factions deleted since. It is not drawn, so it has no front. */
function visibleTerritories({ factions, scene }: WarStore): TerritoryMap {
  const visible: TerritoryMap = {};
  for (const { id } of factions) visible[id] = scene.territories[id] ?? null;
  return visible;
}

function ownerAt(territories: TerritoryMap, position: LngLat): FactionId | null {
  for (const [id, territory] of Object.entries(territories)) {
    if (territory && isInsideArea(position[0], position[1], territory)) return id;
  }
  return null;
}

/** 2: the active faction itself. 1: someone in its bloc. 0: anybody else. */
function allegiance(store: WarStore, id: FactionId | null): number {
  if (id === null) return 0;
  if (id === store.activeFactionId) return 2;
  const lead = leadFactionId(store.factions, store.activeFactionId);
  return leadFactionId(store.factions, id) === lead ? 1 : 0;
}

function buildCounters(map: MapLibreMap, store: WarStore, position: LngLat): NewTroop[] {
  const { value, opposingValue, paired, autoAlign } = store.troopTool;
  const territories = visibleTerritories(store);
  const front = paired || autoAlign ? frontNear(map, territories, position) : null;
  const rotation = front && autoAlign ? clampRotation(front.angle) : 0;

  if (!paired) {
    return [{ factionId: ownerAt(territories, position), position, value, rotation, scale: 1 }];
  }

  const { clientWidth, clientHeight } = map.getContainer();
  const em = counterSizePx(clientWidth, clientHeight, map.getZoom() - getStageZoomOffset());

  if (!front) {
    const at = map.project(position);
    const shift = LOOSE_PAIR_EM * em;
    return [
      {
        factionId: store.activeFactionId,
        position: screenToLngLat(map, at.x, at.y - shift),
        value,
        rotation,
        scale: 1,
      },
      {
        factionId: null,
        position: screenToLngLat(map, at.x, at.y + shift),
        value: opposingValue,
        rotation,
        scale: 1,
      },
    ];
  }

  // Straddle the front itself, not the click, so the line runs between the numbers.
  const { centre, normal } = front;
  const beside = (side: 1 | -1, factionId: FactionId | null, count: number): NewTroop => {
    const distance = frontOffsetEm(count, rotation, normal) * em * side;
    return {
      factionId,
      position: screenToLngLat(
        map,
        centre.x + normal[0] * distance,
        centre.y + normal[1] * distance,
      ),
      value: count,
      rotation,
      scale: 1,
    };
  };
  const oursOnRight = allegiance(store, front.right) > allegiance(store, front.left);
  return oursOnRight
    ? [beside(1, front.right, value), beside(-1, front.left, opposingValue)]
    : [beside(-1, front.left, value), beside(1, front.right, opposingValue)];
}

export function alignToFront(map: MapLibreMap, troop: TroopMarker): void {
  const store = useWarStore.getState();
  const front = frontNear(map, visibleTerritories(store), troop.position);
  if (!front) {
    store.toast("info", "No front near this counter. Drag it closer to a border first.");
    return;
  }
  const rotation = Math.round(clampRotation(front.angle));
  // Already lined up: a change to nothing would only add an undo step.
  if (rotation !== troop.rotation) store.updateTroop(troop.id, { rotation });
}

/** Click-to-place for the troop and stamp tools; elsewhere a click on the map deselects. */
export function useMarkerPlacement(map: MapLibreMap, enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return;
    const onClick = (event: MapMouseEvent) => {
      const store = useWarStore.getState();
      const landed = pointToLngLat(map, event.point.x, event.point.y);
      if (!landed || (store.tool !== "troops" && store.tool !== "stamp")) {
        if (store.selection) store.select(null);
        return;
      }
      const position: LngLat = [wrapLongitude(landed[0]), landed[1]];
      if (store.tool === "stamp") {
        store.addStamp({ kind: store.stampKind, position, rotation: 0, scale: 1 });
        if (store.selection) store.select(null);
        return;
      }
      const [first] = store.addTroops(buildCounters(map, store, position));
      if (!first) return;
      store.select({ type: "troop", id: first });
      // On a phone this would throw the keyboard up over the map.
      if (!window.matchMedia("(pointer: coarse)").matches) useFocusRequest.getState().request(first);
    };
    map.on("click", onClick);
    return () => {
      map.off("click", onClick);
    };
  }, [map, enabled]);
}
