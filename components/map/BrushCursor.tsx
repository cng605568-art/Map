"use client";

import { circle } from "@turf/turf";
import type { Map as MapLibreMap } from "maplibre-gl";
import { useEffect, useRef } from "react";
import { clamp, cx } from "@/lib/utils";
import { selectActiveFaction, useWarStore } from "@/store/warStore";
import type { LngLat } from "@/types/war";
import { isFacingCamera, isGlobe, pointToLngLat } from "./tools/screenGeo";
import { useToolStore } from "./tools/toolStore";

const RING_STEPS = 72;

/** SVG path of the brush footprint, projected so it is true to scale anywhere on the map. */
function ringPath(map: MapLibreMap, center: LngLat, radiusKm: number): string {
  const ring = circle(center, radiusKm, { steps: RING_STEPS, units: "kilometers" }).geometry
    .coordinates[0];
  if (!ring) return "";
  const globe = isGlobe(map);
  let path = "";
  let drawing = false;
  let broken = false;
  for (const [lng = 0, lat = 0] of ring) {
    const { x, y } = map.project([lng, lat]);
    // Points past the horizon would otherwise show through the planet.
    if (globe && !isFacingCamera(map, [lng, lat], x, y)) {
      drawing = false;
      broken = true;
      continue;
    }
    path += `${drawing ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`;
    drawing = true;
  }
  return path && !broken ? `${path}Z` : path;
}

/**
 * The brush outline under the pointer. Drawn as SVG and moved straight from the
 * pointer event, because a map layer would trail behind by a worker round trip.
 */
export function BrushCursor({ map }: { map: MapLibreMap }) {
  const visible = useWarStore((s) => s.tool === "brush" && !s.cinema);
  const grabbing = useToolStore((s) => s.grabbing);
  const isPainting = useWarStore((s) => s.isPainting);
  const color = useWarStore((s) => selectActiveFaction(s)?.border ?? "#ffffff");
  const svgRef = useRef<SVGSVGElement>(null);
  const shown = visible && !grabbing;

  useEffect(() => {
    const svg = svgRef.current;
    if (!shown || !svg) return;
    const paths = svg.querySelectorAll("path");
    const canvas = map.getCanvas();
    const container = map.getCanvasContainer();
    let pointer: { x: number; y: number } | null = null;
    let shift = false;

    const draw = () => {
      const center = pointer && pointToLngLat(map, pointer.x, pointer.y);
      const { brush } = useWarStore.getState();
      const path = center ? ringPath(map, center, brush.radiusKm) : "";
      for (const element of paths) element.setAttribute("d", path);
      svg.toggleAttribute("data-erase", (brush.mode === "erase") !== shift);
      svg.style.visibility = path ? "visible" : "hidden";
    };

    const hide = () => {
      pointer = null;
      draw();
    };
    const onPointer = (event: PointerEvent) => {
      shift = event.shiftKey;
      if (event.target !== canvas) {
        // Over a counter or a stamp a press grabs that, so nothing would be painted.
        hide();
        return;
      }
      const rect = canvas.getBoundingClientRect();
      // A stroke that leaves the stage runs along its edge, and so does the ring.
      pointer = {
        x: clamp(event.clientX - rect.left, 0, rect.width),
        y: clamp(event.clientY - rect.top, 0, rect.height),
      };
      draw();
    };
    // A finger leaves nothing behind to preview.
    const onPointerUp = (event: PointerEvent) => {
      if (event.pointerType === "touch") hide();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Shift") return;
      shift = event.type === "keydown";
      draw();
    };

    draw();
    container.addEventListener("pointermove", onPointer);
    container.addEventListener("pointerdown", onPointer);
    container.addEventListener("pointerup", onPointerUp);
    container.addEventListener("pointercancel", hide);
    container.addEventListener("pointerleave", hide);
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKey);
    map.on("move", draw);
    map.on("projectiontransition", draw);
    const unsubscribe = useWarStore.subscribe((s) => s.brush, draw);
    return () => {
      container.removeEventListener("pointermove", onPointer);
      container.removeEventListener("pointerdown", onPointer);
      container.removeEventListener("pointerup", onPointerUp);
      container.removeEventListener("pointercancel", hide);
      container.removeEventListener("pointerleave", hide);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKey);
      map.off("move", draw);
      map.off("projectiontransition", draw);
      unsubscribe();
    };
  }, [map, shown]);

  if (!shown) return null;
  return (
    <svg
      ref={svgRef}
      className={cx("brush-cursor", isPainting && "brush-cursor--painting")}
      style={{ color, visibility: "hidden" }}
      aria-hidden="true"
    >
      <path className="brush-cursor__shade" />
      <path className="brush-cursor__ring" />
    </svg>
  );
}
