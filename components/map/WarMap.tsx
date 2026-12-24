"use client";

import { type GeoJSONSource, Map as MapLibreMap, setWorkerUrl } from "maplibre-gl";
import { useEffect, useRef, useState } from "react";
import { toggleCountry } from "@/components/battle/battleActions";
import { Button } from "@/components/ui/Button";
import { SATELLITE_ATTRIBUTION } from "@/lib/constants";
import { type CountryData, loadCountries, withOutlines } from "@/lib/countries";
import { getGeoClient } from "@/lib/geoClient";
import { buildMapStyle, LAYERS, SOURCES } from "@/lib/mapStyle";
import { attachRenderQuality, startingRatio, useGraphics } from "@/lib/renderQuality";
import { startTilePrefetch } from "@/lib/tilePrefetch";
import { useBattleStore } from "@/store/battleStore";
import { useMapStore } from "@/store/mapStore";
import { useWarStore } from "@/store/warStore";
import type { ToolId } from "@/types/war";
import { BrushCursor } from "./BrushCursor";
import { CountryTooltip } from "./CountryTooltip";
import "./map.css";
import { attachBrushTool } from "./tools/brushTool";
import { attachCameraSync } from "./tools/cameraSync";
import { attachCountryTool } from "./tools/countryTool";
import { attachFocusRing, attachMiddleDragPan, setClickZoom } from "./tools/navigation";
import { attachSpaceBackdrop } from "./tools/spaceBackdrop";
import { attachStageFraming, firstCamera } from "./tools/stageFraming";
import { attachTerritorySync } from "./tools/territorySync";
import { useToolStore } from "./tools/toolStore";

// Without this the bundler never emits the worker, and no source ever loads.
setWorkerUrl(new URL("maplibre-gl/dist/maplibre-gl-worker.mjs", import.meta.url).toString());

const CONTEXT_RESTORE_MS = 5000;
const CURSOR_IDLE_MS = 1800;
/** Failed tiles in a row, with none loading in between, before saying so. */
const TILE_FAILURE_LIMIT = 8;

type Failure = "unsupported" | "lost";

function createMap(container: HTMLElement): MapLibreMap {
  const { camera, settings } = useWarStore.getState();
  return new MapLibreMap({
    container,
    style: buildMapStyle(settings.projection, settings.showBorders),
    ...firstCamera(container, camera),
    maxZoom: 17,
    maxPitch: 72,
    attributionControl: false,
    trackResize: false,
    pixelRatio: startingRatio(useGraphics.getState().graphics),
    // Smooths the globe's rim; dense screens do not need it.
    canvasContextAttributes: { antialias: window.devicePixelRatio < 2 },
    locale: { "Map.Title": "War map" },
  });
}

/** Tells the user once when satellite tiles stop arriving. */
function attachTileWatch(map: MapLibreMap): () => void {
  let failures = 0;
  let told = false;
  const onError = (event: object) => {
    if (!("sourceId" in event) || event.sourceId !== SOURCES.satellite) return;
    failures += 1;
    if (failures < TILE_FAILURE_LIMIT || told) return;
    told = true;
    useWarStore
      .getState()
      .toast("error", "Satellite imagery is not loading. Check your internet connection.");
  };
  const onData = (event: { sourceId: string; tile?: unknown }) => {
    if (event.sourceId !== SOURCES.satellite || !event.tile) return;
    failures = 0;
    told = false;
  };
  map.on("error", onError);
  map.on("sourcedata", onData);
  return () => {
    map.off("error", onError);
    map.off("sourcedata", onData);
  };
}

function showCountries(map: MapLibreMap, { countries, borders }: CountryData): void {
  void map.getSource<GeoJSONSource>(SOURCES.countries)?.setData(withOutlines(countries));
  void map.getSource<GeoJSONSource>(SOURCES.borders)?.setData(borders);
}

function attachTool(map: MapLibreMap, tool: ToolId): (() => void) | undefined {
  setClickZoom(map, tool);
  if (tool === "brush") return attachBrushTool(map);
  if (tool === "country") return attachCountryTool(map);
  return undefined;
}

export function WarMap() {
  const containerRef = useRef<HTMLDivElement>(null);
  const spaceRef = useRef<HTMLDivElement>(null);
  /** Set once the style is ready, so everything below can use its layers. */
  const [map, setMap] = useState<MapLibreMap | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [idle, setIdle] = useState(false);
  const tool = useWarStore((s) => s.tool);
  const cinema = useWarStore((s) => s.cinema);
  const projection = useWarStore((s) => s.settings.projection);
  const showBorders = useWarStore((s) => s.settings.showBorders);
  const cinemaCredit = useWarStore((s) => s.settings.cinemaCredit);
  const grabbing = useToolStore((s) => s.grabbing);
  const battle = useBattleStore((s) => s.phase);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let instance: MapLibreMap;
    try {
      instance = createMap(container);
    } catch {
      container.replaceChildren();
      setFailure("unsupported");
      return;
    }

    const detach = [
      attachStageFraming(instance, container),
      attachCameraSync(instance),
      attachMiddleDragPan(instance),
      attachFocusRing(instance),
      attachTileWatch(instance),
      attachRenderQuality(instance),
    ];
    let lostTimer = 0;
    let disposed = false;
    instance.on("webglcontextlost", () => {
      lostTimer = window.setTimeout(() => setFailure("lost"), CONTEXT_RESTORE_MS);
    });
    instance.on("webglcontextrestored", () => {
      window.clearTimeout(lostTimer);
      setFailure(null);
    });
    instance.once("style.load", () => {
      if (disposed) return;
      detach.push(attachTerritorySync(instance));
      setMap(instance);
      useMapStore.getState().setMap(instance);
    });

    return () => {
      disposed = true;
      window.clearTimeout(lostTimer);
      useMapStore.getState().setMap(null);
      setMap(null);
      for (const stop of detach) stop();
      instance.remove();
    };
  }, []);

  useEffect(() => {
    if (!map) return;
    let cancelled = false;
    loadCountries().then(
      (data) => {
        if (cancelled) return;
        showCountries(map, data);
        getGeoClient().setLand(data.countries);
        useMapStore.getState().setCountries(data.countries);
      },
      (error: unknown) => {
        if (cancelled) return;
        useMapStore
          .getState()
          .setCountriesError(error instanceof Error ? error.message : "Countries did not load.");
      },
    );
    return () => {
      cancelled = true;
    };
  }, [map]);

  useEffect(() => (map ? startTilePrefetch() : undefined), [map]);

  useEffect(() => {
    if (map && map.getProjection()?.type !== projection) map.setProjection({ type: projection });
  }, [map, projection]);

  useEffect(() => {
    map?.setLayoutProperty(LAYERS.borders, "visibility", showBorders ? "visible" : "none");
  }, [map, showBorders]);

  useEffect(() => {
    const space = spaceRef.current;
    if (!map || !space || projection !== "globe") return;
    return attachSpaceBackdrop(map, space);
  }, [map, projection]);

  useEffect(() => {
    if (!map) return;
    if (battle === "off") return attachTool(map, tool);
    // While a battle runs the map is only there to be watched and moved.
    setClickZoom(map, battle === "setup" ? "country" : "pan");
    if (battle !== "setup") return;
    return attachCountryTool(map, (country) => toggleCountry(country.properties.id));
  }, [map, tool, battle]);

  useEffect(() => {
    const container = containerRef.current;
    if (!cinema || !container) return;
    let timer = 0;
    const wake = () => {
      setIdle(false);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setIdle(true), CURSOR_IDLE_MS);
    };
    wake();
    container.addEventListener("pointermove", wake);
    container.addEventListener("pointerdown", wake);
    return () => {
      window.clearTimeout(timer);
      container.removeEventListener("pointermove", wake);
      container.removeEventListener("pointerdown", wake);
      setIdle(false);
    };
  }, [cinema]);

  return (
    <div
      className="war-map"
      data-tool={tool}
      data-grabbing={grabbing || undefined}
      data-idle={idle || undefined}
    >
      {projection === "globe" && <div ref={spaceRef} className="war-map__space" />}
      <div ref={containerRef} className="war-map__canvas" />
      {map && <BrushCursor map={map} />}
      {map && <CountryTooltip map={map} />}
      {(!cinema || cinemaCredit) && !failure && (
        <p className="war-map__credit" data-cinema={cinema || undefined}>
          {SATELLITE_ATTRIBUTION}
        </p>
      )}
      {failure && <MapFailure failure={failure} />}
    </div>
  );
}

function MapFailure({ failure }: { failure: Failure }) {
  return (
    <div className="map-failure" role="alert">
      <div className="map-failure__body">
        <h2 className="text-[15px] font-semibold text-white">
          {failure === "lost" ? "The graphics driver stopped the map" : "The map needs WebGL 2"}
        </h2>
        <p className="mt-2 text-[13px] leading-relaxed text-chrome-300">
          {failure === "lost"
            ? "Your work is still here. Save the project from the top bar, then reload the page. Closing other heavy tabs or apps helps."
            : "This browser has it turned off or does not support it. Turn on hardware acceleration in the browser settings, restart the browser, and update the graphics driver if that does not help."}
        </p>
        <Button className="mt-4" onClick={() => window.location.reload()}>
          Reload the page
        </Button>
      </div>
    </div>
  );
}
