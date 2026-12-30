import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { getCloudTile } from "@/components/hud/cloudTexture";
import { BATTLE_ICONS } from "@/components/map/BattleIcons";
import { paintSprite } from "@/components/map/units/drawUnits";
import type { Faction, Flag, Keyframe, StampKind } from "@/types/war";
import { decode, loadFlag, svgUrl } from "./flagImages";

/* Pictures that a video is put together from. All of them are at hand before it starts. */

/** Larger than a stamp ever gets in a 1080p video. */
const STAMP_PX = 176;
/** Room around a stamp for its shadow, as a share of its size. */
export const STAMP_MARGIN = 0.1;

export interface Artwork {
  flags: ReadonlyMap<string, CanvasImageSource & { width: number; height: number }>;
  /** The same flags, small and ready for the units in the field. */
  units: ReadonlyMap<string, HTMLCanvasElement>;
  stamps: ReadonlyMap<StampKind, HTMLCanvasElement>;
  clouds: HTMLCanvasElement;
}

export function flagKey(flag: Flag): string {
  return flag.src ?? flag.code ?? flag.id;
}

async function drawStamp(kind: StampKind): Promise<HTMLCanvasElement> {
  const host = document.createElement("div");
  const root = createRoot(host);
  flushSync(() => root.render(createElement(BATTLE_ICONS[kind].Icon, { size: STAMP_PX })));
  const markup = host.innerHTML;
  root.unmount();
  const icon = await decode(svgUrl(markup, STAMP_PX, STAMP_PX));
  const margin = Math.round(STAMP_PX * STAMP_MARGIN);
  const canvas = document.createElement("canvas");
  canvas.width = STAMP_PX + margin * 2;
  canvas.height = STAMP_PX + margin * 2;
  const context = canvas.getContext("2d");
  if (context) {
    // The drop shadow of markers.css, on a stamp three times as large.
    context.shadowColor = "rgb(0 0 0 / 55%)";
    context.shadowBlur = 7;
    context.shadowOffsetY = 3;
    context.drawImage(icon, margin, margin, STAMP_PX, STAMP_PX);
  }
  return canvas;
}

export async function loadArtwork(
  factions: readonly Faction[],
  keyframes: readonly Keyframe[],
  /** Flags of the armies along the fronts. */
  armies: readonly Flag[],
): Promise<Artwork> {
  const wanted = new Map<string, Flag>();
  const want = (flag: Flag | null | undefined) => {
    if (flag) wanted.set(flagKey(flag), flag);
  };
  const kinds = new Set<StampKind>();
  for (const faction of factions) want(faction.flag);
  for (const flag of armies) want(flag);
  for (const { scene } of keyframes) {
    for (const flag of Object.values(scene.allies).flat()) want(flag);
    want(scene.headline?.flag);
    for (const stamp of scene.stamps) kinds.add(stamp.kind);
  }
  const [flags, stamps, clouds] = await Promise.all([
    Promise.all([...wanted].map(async ([key, flag]) => [key, await loadFlag(flag)] as const)),
    Promise.all([...kinds].map(async (kind) => [kind, await drawStamp(kind)] as const)),
    getCloudTile(),
  ]);
  return {
    flags: new Map(flags.flatMap(([key, image]) => (image ? [[key, image] as const] : []))),
    units: new Map(flags.map(([key, image]) => [key, paintSprite(image)])),
    stamps: new Map(stamps),
    clouds,
  };
}
