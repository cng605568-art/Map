import { area as areaOf } from "@turf/turf";
import type { Map as MapLibreMap, MapMouseEvent } from "maplibre-gl";
import { createCountryLookup, isInsideArea, type CountryLookup } from "@/lib/countries";
import { getGeoClient } from "@/lib/geoClient";
import { LAYERS, SOURCES } from "@/lib/mapStyle";
import { useMapStore } from "@/store/mapStore";
import { selectActiveFaction, useWarStore } from "@/store/warStore";
import type { CountryFeature, FactionId, LngLat, TerritoryUpdate } from "@/types/war";
import { enqueueEdit } from "./editQueue";
import { pointToLngLat, wrapLongitude } from "./screenGeo";
import { useToolStore } from "./toolStore";

/** How far, in px, a click may miss a small island and still count. */
const NEAR_MISS_PX = 7;
/** Below this share of a country's area, a claim has nothing left to take. */
const ALREADY_OWNED_SHARE = 0.002;
/** Attempts to land a claim while something else keeps changing the map. */
const MAX_ATTEMPTS = 4;

/* ------------------------------------------------------------------ */
/* Claims                                                              */
/* ------------------------------------------------------------------ */

interface Claim {
  country: CountryFeature;
  factionId: FactionId;
  /** Give the country up instead of taking it. */
  release: boolean;
  /** The project that was open when it was made. */
  epoch: number;
}

async function computeClaim(
  claim: Claim,
): Promise<{ update: TerritoryUpdate; receiver: FactionId | null }> {
  const { geometry } = claim.country;
  const { territories } = useWarStore.getState().scene;
  const client = getGeoClient();
  if (!claim.release) {
    const update = await client.assignArea(territories, claim.factionId, geometry);
    const countryKm2 = areaOf(geometry) / 1e6;
    if (update.gainedKm2 > countryKm2 * ALREADY_OWNED_SHARE) {
      return { update, receiver: claim.factionId };
    }
  }
  return { update: await client.assignArea(territories, null, geometry), receiver: null };
}

async function settleClaim(claim: Claim): Promise<void> {
  if (useWarStore.getState().projectEpoch !== claim.epoch) return;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const before = useWarStore.getState().scene.territories;
    const { update, receiver } = await computeClaim(claim);
    const state = useWarStore.getState();
    if (state.projectEpoch !== claim.epoch) return;
    if (state.scene.territories !== before) continue;
    if (Object.keys(update.changed).length === 0) return;
    state.checkpoint();
    // Annexing by click is a map edit, not a battle: it costs no lives.
    state.applyTerritoryUpdate({ changed: update.changed, gainedKm2: 0, lostKm2: {} }, receiver);
    return;
  }
  throw new Error("The map kept changing");
}

function enqueueClaim(claim: Claim): void {
  enqueueEdit(() =>
    settleClaim(claim).catch(() => {
      useWarStore
        .getState()
        .toast("error", `${claim.country.properties.name} could not be assigned. Click it again.`);
    }),
  );
}

/* ------------------------------------------------------------------ */
/* Pointer handling                                                    */
/* ------------------------------------------------------------------ */

interface Hit {
  country: CountryFeature;
  /** Where on it: beside the pointer for a near miss. */
  at: LngLat;
}

/** Annexes the clicked country for the active faction, or releases it. */
function claimCountry(country: CountryFeature, release: boolean): void {
  const state = useWarStore.getState();
  if (!selectActiveFaction(state)) return;
  if (state.playback.status === "playing") state.setPlayback({ status: "paused" });
  enqueueClaim({ country, factionId: state.activeFactionId, release, epoch: state.projectEpoch });
}

/** Hovering and clicking countries. What a click does is up to the caller. */
export function attachCountryTool(
  map: MapLibreMap,
  onPick: (country: CountryFeature, isAlternate: boolean) => void = claimCountry,
): () => void {
  const canvas = map.getCanvas();
  const container = map.getCanvasContainer();
  let lookup: CountryLookup | null = null;
  let hovered: Hit | null = null;
  let pointer: { x: number; y: number } | null = null;
  let dragged = false;

  const readCountries = () => {
    const { countries } = useMapStore.getState();
    lookup = countries && createCountryLookup(countries);
  };

  const hitAt = (x: number, y: number): Hit | null => {
    const probe = (px: number, py: number): Hit | null => {
      const location = pointToLngLat(map, px, py);
      if (!location || !lookup) return null;
      const at: LngLat = [wrapLongitude(location[0]), location[1]];
      const country = lookup(at[0], at[1]);
      return country && { country, at };
    };
    const direct = probe(x, y);
    if (direct) return direct;
    for (let i = 0; i < 8; i += 1) {
      const angle = (i * Math.PI) / 4;
      const near = probe(x + Math.cos(angle) * NEAR_MISS_PX, y + Math.sin(angle) * NEAR_MISS_PX);
      if (near) return near;
    }
    return null;
  };

  const setHighlight = (hit: Hit | null) => {
    const previous = hovered?.country;
    const next = hit?.country;
    hovered = hit;
    if (next === previous) return;
    const { countries: source } = SOURCES;
    if (previous) map.setFeatureState({ source, id: previous.properties.id }, { hover: false });
    if (next) map.setFeatureState({ source, id: next.properties.id }, { hover: true });
    canvas.style.cursor = next ? "pointer" : "";
  };

  const publishHover = () => {
    const { setHover, hover } = useToolStore.getState();
    if (!hovered) {
      if (hover) setHover(null);
      return;
    }
    const [lng, lat] = hovered.at;
    const { factions, scene } = useWarStore.getState();
    const holder = factions.find((f) => {
      const territory = scene.territories[f.id];
      return !!territory && isInsideArea(lng, lat, territory);
    });
    const { id, name, iso2 } = hovered.country.properties;
    const isSameOwner = hover?.owner?.name === holder?.name && hover?.owner?.color === holder?.border;
    if (hover?.id === id && isSameOwner) return;
    setHover({
      id,
      name,
      iso2,
      owner: holder ? { name: holder.name, color: holder.border } : null,
    });
  };

  const clearHover = () => {
    pointer = null;
    setHighlight(null);
    publishHover();
  };

  const updateHover = (x: number, y: number) => {
    if (useWarStore.getState().playback.status === "playing") {
      clearHover();
      return;
    }
    pointer = { x, y };
    setHighlight(hitAt(x, y));
    publishHover();
  };

  const onPointerMove = (event: PointerEvent) => {
    // Touch has no hover, and a held button means the map is being dragged.
    if (event.pointerType === "touch" || event.buttons !== 0) return;
    if (event.target !== canvas) {
      clearHover();
      return;
    }
    const rect = canvas.getBoundingClientRect();
    updateHover(event.clientX - rect.left, event.clientY - rect.top);
  };

  const onPointerDown = () => {
    dragged = false;
  };

  const onDragStart = () => {
    dragged = true;
    clearHover();
  };

  const onMoveEnd = () => {
    if (pointer) updateHover(pointer.x, pointer.y);
  };

  const onClick = (event: MapMouseEvent) => {
    if (dragged || event.originalEvent.target !== canvas) return;
    const country = hitAt(event.point.x, event.point.y)?.country;
    if (country) onPick(country, event.originalEvent.altKey);
  };

  const setVisible = (visible: boolean) => {
    for (const layer of [LAYERS.countryHoverFill, LAYERS.countryHoverLine]) {
      if (map.getLayer(layer)) {
        map.setLayoutProperty(layer, "visibility", visible ? "visible" : "none");
      }
    }
  };

  const setAccent = (color: string | undefined) => {
    if (!color) return;
    if (map.getLayer(LAYERS.countryHoverFill)) {
      map.setPaintProperty(LAYERS.countryHoverFill, "fill-color", color);
    }
  };

  readCountries();
  setAccent(selectActiveFaction(useWarStore.getState())?.border);
  // Cinema mode keeps the click but shows a clean picture.
  setVisible(!useWarStore.getState().cinema);

  const unsubscribes = [
    useMapStore.subscribe((state, previous) => {
      if (state.countries !== previous.countries) readCountries();
    }),
    useWarStore.subscribe((s) => selectActiveFaction(s)?.border, setAccent),
    useWarStore.subscribe((s) => s.cinema, (cinema) => setVisible(!cinema)),
    useWarStore.subscribe((s) => s.scene.territories, publishHover),
  ];
  container.addEventListener("pointermove", onPointerMove);
  container.addEventListener("pointerleave", clearHover);
  canvas.addEventListener("pointerdown", onPointerDown);
  map.on("click", onClick);
  map.on("dragstart", onDragStart);
  map.on("rotatestart", onDragStart);
  map.on("moveend", onMoveEnd);

  return () => {
    clearHover();
    setVisible(false);
    canvas.style.cursor = "";
    for (const unsubscribe of unsubscribes) unsubscribe();
    container.removeEventListener("pointermove", onPointerMove);
    container.removeEventListener("pointerleave", clearHover);
    canvas.removeEventListener("pointerdown", onPointerDown);
    map.off("click", onClick);
    map.off("dragstart", onDragStart);
    map.off("rotatestart", onDragStart);
    map.off("moveend", onMoveEnd);
  };
}
