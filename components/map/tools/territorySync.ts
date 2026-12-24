import type { GeoJSONSource, GeoJSONSourceDiff, Map as MapLibreMap } from "maplibre-gl";
import type { Feature, MultiLineString, MultiPolygon, Position } from "geojson";
import { openAtDateline, touchesDateline } from "@/lib/countries";
import { TERRITORY_FILL_OPACITY } from "@/lib/constants";
import { conquestStage } from "@/lib/conquest/stage";
import { LAYERS, SOURCES } from "@/lib/mapStyle";
import { useWarStore } from "@/store/warStore";
import type { Faction, FactionId, Territory, TerritoryMap } from "@/types/war";
import { createConquestLayers } from "./conquestLayer";
import { GlowLayer, type GlowOutline } from "./glowLayer";

/** Longest wait for tiles before the next update may go out regardless. */
const SETTLE_LIMIT_MS = 100;

const outlineId = (id: FactionId) => `${id}/outline`;

/** Twice the signed area: positive when the ring runs counter-clockwise. */
function winding(ring: Position[]): number {
  let sum = 0;
  for (let i = 1; i < ring.length; i += 1) {
    const [ax = 0, ay = 0] = ring[i - 1] ?? [];
    const [bx = 0, by = 0] = ring[i] ?? [];
    sum += (bx - ax) * (by + ay);
  }
  return -sum;
}

/** The outline without its cut at ±180°, running with its own land on the right. */
function openOutline(territory: MultiPolygon): MultiLineString {
  const lines = territory.coordinates.flatMap((rings) =>
    rings.flatMap((ring, index) => {
      const landOnLeft = winding(ring) > 0 === (index === 0);
      return openAtDateline(landOnLeft ? [...ring].reverse() : ring);
    }),
  );
  return { type: "MultiLineString", coordinates: lines };
}

/**
 * One polygon carries both fill and outline. Land cut at the dateline gets its
 * outline as a feature of its own, so the cut is not drawn as a glowing front.
 */
function toFeatures(id: FactionId, { territory, fill, border }: GlowOutline): Feature[] {
  const cut = touchesDateline(territory);
  const area: Feature = {
    type: "Feature",
    id,
    properties: { fill, border, outlined: !cut },
    geometry: territory,
  };
  if (!cut) return [area];
  return [
    area,
    {
      type: "Feature",
      id: outlineId(id),
      properties: { fill, border, outlined: true },
      geometry: openOutline(territory),
    },
  ];
}

function hasLand(territory: Territory | undefined): territory is MultiPolygon {
  return !!territory && territory.coordinates.length > 0;
}

/** Whether the conquest layer is drawing just what the store holds. */
function isFilmed(): boolean {
  const { frame, standsFor, isReady } = conquestStage.getState();
  return isReady && frame !== null && standsFor === useWarStore.getState().scene.territories;
}

/**
 * Mirrors territories and faction colours into the map sources, outside React.
 *
 * While the conquest layer shows fronts on the move, these layers are hidden and rest.
 * They take over again once they have caught up with whatever the store holds by then.
 *
 * Only one update is ever in flight: the next one leaves once the worker has
 * re-tiled the last, and is diffed against the store at that moment. States that
 * arrive in between are skipped, so painting can outrun the worker without
 * building up a queue of stale fronts.
 */
export function attachTerritorySync(map: MapLibreMap): () => void {
  let glow = new GlowLayer(LAYERS.territoryGlow);
  let drawn = new Map<FactionId, GlowOutline>();
  let frame = 0;
  let busy = false;
  let dirty = false;
  let disposed = false;
  let settle: (() => void) | null = null;
  let seenTerritories: TerritoryMap | null = null;
  let seenFactions: readonly Faction[] | null = null;
  let isHidden = false;

  const getSource = () => map.getSource<GeoJSONSource>(SOURCES.territories);

  /** What has to change for the map to match the store, or null when it does. */
  const nextDiff = (): GeoJSONSourceDiff | null => {
    const { scene, factions } = useWarStore.getState();
    if (scene.territories === seenTerritories && factions === seenFactions) return null;
    seenTerritories = scene.territories;
    seenFactions = factions;

    const add: Feature[] = [];
    const remove: string[] = [];
    const next = new Map<FactionId, GlowOutline>();
    for (const { id, fill, border } of factions) {
      const territory = scene.territories[id];
      if (!hasLand(territory)) continue;
      const previous = drawn.get(id);
      if (
        previous &&
        previous.territory === territory &&
        previous.fill === fill &&
        previous.border === border
      ) {
        next.set(id, previous);
        continue;
      }
      const entry = { territory, fill, border };
      next.set(id, entry);
      add.push(...toFeatures(id, entry));
      remove.push(outlineId(id));
    }
    for (const id of drawn.keys()) if (!next.has(id)) remove.push(id, outlineId(id));
    drawn = next;
    return add.length > 0 || remove.length > 0 ? { add, remove } : null;
  };

  const tilesSettled = () =>
    new Promise<void>((resolve) => {
      if (disposed || map.isSourceLoaded(SOURCES.territories)) {
        resolve();
        return;
      }
      const timer = window.setTimeout(() => settle?.(), SETTLE_LIMIT_MS);
      settle = () => {
        window.clearTimeout(timer);
        settle = null;
        resolve();
      };
    });

  const setHidden = (hidden: boolean) => {
    if (isHidden === hidden || !map.getLayer(LAYERS.territoryFill)) return;
    isHidden = hidden;
    glow.isVisible = !hidden;
    map.setPaintProperty(LAYERS.territoryFill, "fill-opacity", hidden ? 0 : TERRITORY_FILL_OPACITY);
    map.setPaintProperty(LAYERS.territoryCore, "line-opacity", hidden ? 0 : 1);
  };

  /** Changes places with the conquest layer, both within the same frame. */
  const takeOver = () => {
    if (disposed || isFilmed()) return;
    setHidden(false);
    if (conquestStage.getState().frame) conquestStage.setState({ frame: null, standsFor: null });
  };

  const push = async (diff: GeoJSONSourceDiff) => {
    busy = true;
    try {
      await getSource()?.updateData(diff);
      await tilesSettled();
      // Only now, or the light would run ahead of the land it belongs to.
      if (!disposed) {
        glow.show(drawn);
        takeOver();
      }
    } catch {
      rebuild();
    } finally {
      busy = false;
      if (dirty) schedule();
    }
  };

  const flush = () => {
    frame = 0;
    if (disposed || busy) return;
    dirty = false;
    if (isFilmed()) return;
    const diff = nextDiff();
    if (diff) void push(diff);
    else takeOver();
  };

  function schedule() {
    dirty = true;
    if (!disposed && !busy && frame === 0) frame = requestAnimationFrame(flush);
  }

  /** Replaces everything, for a fresh style or after a diff the worker refused. */
  function rebuild() {
    if (disposed) return;
    drawn = new Map();
    seenTerritories = null;
    seenFactions = null;
    const diff = nextDiff();
    void getSource()?.setData({ type: "FeatureCollection", features: diff?.add ?? [] });
    if (!map.getLayer(LAYERS.territoryGlow)) {
      // MapLibre drops custom layers with a lost context, and everything they had made in it.
      glow = new GlowLayer(LAYERS.territoryGlow);
      map.addLayer(glow, LAYERS.territoryCore);
      const conquest = createConquestLayers({
        fill: LAYERS.conquestFill,
        light: LAYERS.conquestLight,
      });
      map.addLayer(conquest.fill, LAYERS.borders);
      map.addLayer(conquest.light, LAYERS.territoryCore);
    }
    glow.show(drawn);
    isHidden = false;
    setHidden(isFilmed());
  }

  const onSourceData = (event: { sourceId: string }) => {
    if (settle && event.sourceId === SOURCES.territories && map.isSourceLoaded(SOURCES.territories)) {
      settle();
    }
  };

  rebuild();
  map.on("sourcedata", onSourceData);
  // Fires again once the style is back after a lost WebGL context.
  map.on("style.load", rebuild);
  const unsubscribe = useWarStore.subscribe((state, previous) => {
    if (
      state.scene.territories !== previous.scene.territories ||
      state.factions !== previous.factions
    ) {
      schedule();
    }
  });

  const stopWatching = conquestStage.subscribe((state, previous) => {
    if (state.frame === previous.frame && state.standsFor === previous.standsFor) return;
    if (isFilmed()) setHidden(true);
    else if (state.frame) schedule();
  });

  return () => {
    disposed = true;
    stopWatching();
    cancelAnimationFrame(frame);
    unsubscribe();
    settle?.();
    map.off("sourcedata", onSourceData);
    map.off("style.load", rebuild);
  };
}
