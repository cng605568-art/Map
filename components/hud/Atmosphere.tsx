"use client";

import type { Map as MapLibreMap } from "maplibre-gl";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useMapStore } from "@/store/mapStore";
import { useWarStore } from "@/store/warStore";
import type { ProjectionMode } from "@/types/war";
import {
  CloudDrift,
  cloudOpacity,
  cloudScale,
  cloudTileSize,
  MIN_SHEET_SCALE,
} from "./cloudSheet";
import { CLOUD_TILE_SIZE, getCloudTile } from "./cloudTexture";
import "./hud.css";

/** Drift moves a quarter pixel per tick: smooth, without waking the page 60x a second. */
const DRIFT_TICK_MS = 50;

function wrap(value: number, period: number): number {
  return ((value % period) + period) % period;
}

/**
 * One pre-rendered sheet of tiled cloud, larger than the map by one tile, that is
 * only ever moved with a transform. Offsets wrap at the tile size.
 */
function attachClouds(
  canvas: HTMLCanvasElement,
  container: HTMLElement,
  map: MapLibreMap,
  tile: HTMLCanvasElement,
  projection: ProjectionMode,
): () => void {
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  let tileSize = 0;
  let sheetSize = 0;
  let halfDiagonal = 1;
  const sheet = new CloudDrift(map);
  let transform = "";
  let opacity = "";

  const place = () => {
    const visible = cloudOpacity(map, projection, halfDiagonal);
    const margin = (sheetSize - tileSize) / 2;
    const left = -(margin + wrap(sheet.x, tileSize));
    const top = -(margin + wrap(sheet.y, tileSize));
    const nextTransform = `rotate(${-map.getBearing()}deg) scale(${cloudScale(map)}) translate3d(${left}px, ${top}px, 0)`;
    const nextOpacity = visible.toFixed(3);
    if (nextTransform !== transform) canvas.style.transform = transform = nextTransform;
    if (nextOpacity !== opacity) {
      canvas.style.opacity = opacity = nextOpacity;
      canvas.style.visibility = visible > 0 ? "visible" : "hidden";
    }
  };

  const resize = () => {
    const { clientWidth: width, clientHeight: height } = container;
    if (width === 0 || height === 0) return;
    const diagonal = Math.hypot(width, height);
    halfDiagonal = diagonal / 2;
    const nextTile = cloudTileSize(width, height);
    const nextSheet = nextTile + Math.ceil(diagonal / MIN_SHEET_SCALE / 256) * 256;
    if (nextTile !== tileSize || nextSheet !== sheetSize) {
      tileSize = nextTile;
      sheetSize = nextSheet;
      const texels = Math.round((sheetSize / tileSize) * CLOUD_TILE_SIZE);
      canvas.width = texels;
      canvas.height = texels;
      canvas.style.width = `${sheetSize}px`;
      canvas.style.height = `${sheetSize}px`;
      const context = canvas.getContext("2d");
      const pattern = context?.createPattern(tile, "repeat");
      if (context && pattern) {
        context.fillStyle = pattern;
        context.fillRect(0, 0, texels, texels);
      }
    }
    place();
  };

  const onMove = () => {
    sheet.follow(!reducedMotion.matches);
    place();
  };

  let driftedAt = performance.now();
  const drift = window.setInterval(() => {
    const now = performance.now();
    // Capped so a background tab does not come back to a jump.
    const seconds = Math.min(0.25, (now - driftedAt) / 1000);
    driftedAt = now;
    if (reducedMotion.matches || opacity === "0.000") return;
    sheet.blow(seconds);
    place();
  }, DRIFT_TICK_MS);

  const observer = new ResizeObserver(resize);
  observer.observe(container);
  resize();
  map.on("move", onMove);

  return () => {
    window.clearInterval(drift);
    observer.disconnect();
    map.off("move", onMove);
  };
}

function Clouds({ map }: { map: MapLibreMap }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const projection = useWarStore((s) => s.settings.projection);

  useEffect(() => {
    let detach: (() => void) | null = null;
    let cancelled = false;
    void getCloudTile().then((tile) => {
      const canvas = ref.current;
      const container = canvas?.parentElement;
      if (cancelled || !canvas || !container) return;
      detach = attachClouds(canvas, container, map, tile, projection);
      canvas.dataset.ready = "";
    });
    return () => {
      cancelled = true;
      detach?.();
    };
  }, [map, projection]);

  return <canvas ref={ref} className="atmosphere-clouds" />;
}

/**
 * High-altitude look: drifting cloud, haze and a lens vignette. It is mounted
 * inside the map's canvas container, right after the canvas, because markers are
 * later siblings there and must stay crisp on top of it.
 */
export function Atmosphere() {
  const map = useMapStore((s) => s.map);
  const visible = useWarStore((s) => s.settings.showAtmosphere);
  const [host, setHost] = useState<HTMLElement | null>(null);

  useEffect(() => {
    if (!map || !visible) return;
    const element = document.createElement("div");
    element.className = "atmosphere";
    element.setAttribute("aria-hidden", "true");
    map.getCanvas().after(element);
    setHost(element);
    return () => {
      element.remove();
      setHost(null);
    };
  }, [map, visible]);

  if (!map || !host) return null;
  return createPortal(
    <>
      <Clouds map={map} />
      <div className="atmosphere-lens" />
    </>,
    host,
  );
}
