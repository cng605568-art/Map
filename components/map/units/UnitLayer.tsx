"use client";

import type { Map as MapLibreMap } from "maplibre-gl";
import { useEffect } from "react";
import { conquestStage } from "@/lib/conquest/stage";
import { flagUrl } from "@/lib/utils";
import { useMapStore } from "@/store/mapStore";
import { useWarStore } from "@/store/warStore";
import type { Flag } from "@/types/war";
import { drawUnits, paintSprite } from "./drawUnits";

/** Sharper than this, nobody can tell on a flag this small. */
const MAX_RATIO = 2;

/** Flags of the armies in a battle, on a canvas between the sky and the numbers. */
export function UnitLayer() {
  const map = useMapStore((s) => s.map);
  useEffect(() => (map ? attachUnits(map) : undefined), [map]);
  return null;
}

function attachUnits(map: MapLibreMap): () => void {
  const canvas = document.createElement("canvas");
  canvas.className = "unit-layer";
  canvas.setAttribute("aria-hidden", "true");
  map.getCanvasContainer().append(canvas);
  const pen = canvas.getContext("2d");
  const sprites = new SpriteBox(() => draw());
  let isEmpty = true;

  function draw(): void {
    if (!pen) return;
    const { frame, standsFor } = conquestStage.getState();
    const { scene, settings } = useWarStore.getState();
    // As soon as somebody edits the map, the film no longer tells who stands where.
    const units = frame && "units" in frame && standsFor === scene.territories ? frame.units : [];
    if (units.length === 0 && isEmpty) return;
    const { clientWidth: width, clientHeight: height } = map.getContainer();
    const ratio = Math.min(MAX_RATIO, window.devicePixelRatio || 1);
    const [across, down] = [Math.round(width * ratio), Math.round(height * ratio)];
    if (canvas.width !== across || canvas.height !== down) {
      canvas.width = across;
      canvas.height = down;
    }
    pen.setTransform(1, 0, 0, 1, 0, 0);
    pen.clearRect(0, 0, across, down);
    pen.setTransform(across / width, 0, 0, down / height, 0, 0);
    drawUnits(pen, map, settings.projection, units, (flag) => sprites.get(flag));
    isEmpty = units.length === 0;
  }

  // Right after the map, so that flags and ground never come apart.
  map.on("render", draw);
  const stopStage = conquestStage.subscribe(() => map.triggerRepaint());
  return () => {
    map.off("render", draw);
    stopStage();
    canvas.remove();
  };
}

/** Loads each flag once. Until it is there, its units are left out. */
class SpriteBox {
  private readonly sprites = new Map<string, HTMLCanvasElement | null>();

  constructor(private readonly onLoad: () => void) {}

  get(flag: Flag): HTMLCanvasElement | null {
    const url = flagUrl(flag, 160);
    const key = url ?? "";
    const known = this.sprites.get(key);
    if (known !== undefined) return known;
    if (!url) {
      const blank = paintSprite(null);
      this.sprites.set(key, blank);
      return blank;
    }
    this.sprites.set(key, null);
    const image = new Image();
    const keep = (picture: HTMLImageElement | null) => {
      this.sprites.set(key, paintSprite(picture));
      this.onLoad();
    };
    image.onload = () => keep(image);
    image.onerror = () => keep(null);
    image.src = url;
    return null;
  }
}
