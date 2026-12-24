"use client";

import type { Map as MapLibreMap } from "maplibre-gl";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { DEFAULT_CAMERA } from "@/lib/constants";
import { clamp } from "@/lib/utils";
import { useMapStore } from "@/store/mapStore";
import { useWarStore } from "@/store/warStore";
import type { ProjectionMode } from "@/types/war";
import { CLOUD_TILE_SIZE, getCloudTile } from "./cloudTexture";
import "./hud.css";

/** Clouds sit above the ground, so they travel a touch further than it does. */
const PARALLAX = 1.12;
/** Share of the map's zoom that clouds follow; less than 1 reads as altitude. */
const ZOOM_FOLLOW = 0.6;
const MIN_SCALE = 0.7;
const MAX_SCALE = 2.4;
const DRIFT_PX_PER_SECOND = 5;
/** Drift moves a quarter pixel per tick: smooth, without waking the page 60x a second. */
const DRIFT_TICK_MS = 50;
const FADE_START_ZOOM = 5.6;
const FADE_END_ZOOM = 6.9;

function fade(value: number, from: number, to: number): number {
  const t = clamp((value - from) / (to - from), 0, 1);
  return t * t * (3 - 2 * t);
}

function wrap(value: number, period: number): number {
  return ((value % period) + period) % period;
}

function cloudOpacity(map: MapLibreMap, projection: ProjectionMode, halfDiagonal: number): number {
  const zoom = map.getZoom();
  const near = 1 - fade(zoom, FADE_START_ZOOM, FADE_END_ZOOM);
  if (projection === "mercator") return near;
  // A flat cloud sheet must not hang in space once the edge of the globe shows,
  // which happens zoomed out or tilted towards the horizon.
  const latitude = clamp(map.getCenter().lat, -80, 80) * (Math.PI / 180);
  const globeRadius = (512 * 2 ** zoom) / (2 * Math.PI * Math.cos(latitude));
  const level = 1 - fade(map.getPitch(), 15, 32);
  return near * level * fade(globeRadius / halfDiagonal, 0.95, 1.35);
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
  /** The sheet's point under the middle of the map, before wrapping. */
  let x = 0;
  let y = 0;
  let previous = map.getCenter();
  let transform = "";
  let opacity = "";

  const sheetScale = () =>
    clamp(2 ** ((map.getZoom() - DEFAULT_CAMERA.zoom) * ZOOM_FOLLOW), MIN_SCALE, MAX_SCALE);

  const place = () => {
    const visible = cloudOpacity(map, projection, halfDiagonal);
    const margin = (sheetSize - tileSize) / 2;
    const left = -(margin + wrap(x, tileSize));
    const top = -(margin + wrap(y, tileSize));
    const nextTransform = `rotate(${-map.getBearing()}deg) scale(${sheetScale()}) translate3d(${left}px, ${top}px, 0)`;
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
    // Rounded so that dragging a window edge rarely needs a new sheet.
    const nextTile = Math.round(clamp(Math.max(width, height) * 0.8, 900, 2600) / 128) * 128;
    const nextSheet = nextTile + Math.ceil(diagonal / MIN_SCALE / 256) * 256;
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
    const center = map.getCenter();
    const before = map.project(previous);
    const now = map.project(center);
    previous = center;
    const follow = (reducedMotion.matches ? 1 : PARALLAX) / sheetScale();
    const dx = (before.x - now.x) * follow;
    const dy = (before.y - now.y) * follow;
    // Points behind the globe do not project to anything usable.
    if (Number.isFinite(dx) && Number.isFinite(dy)) {
      const angle = map.getBearing() * (Math.PI / 180);
      x -= dx * Math.cos(angle) - dy * Math.sin(angle);
      y -= dx * Math.sin(angle) + dy * Math.cos(angle);
    }
    place();
  };

  let driftedAt = performance.now();
  const drift = window.setInterval(() => {
    const now = performance.now();
    // Capped so a background tab does not come back to a jump.
    const seconds = Math.min(0.25, (now - driftedAt) / 1000);
    driftedAt = now;
    if (reducedMotion.matches || opacity === "0.000") return;
    x -= DRIFT_PX_PER_SECOND * seconds;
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
