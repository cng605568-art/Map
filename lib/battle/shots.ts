import { clamp } from "@/lib/utils";
import type { CameraPose } from "@/types/war";
import type { Grid } from "./grid";
import type { War } from "./war";

/** MapLibre's world is 512 px wide at zoom 0. */
const WORLD_PX = 512;
const MIN_ZOOM = 1;
const MAX_ZOOM = 7.4;
/** Share of the picture kept free at each edge. The HUD lives along the top. */
const MARGIN = { side: 0.09, top: 0.17, bottom: 0.11 };

interface Box {
  west: number;
  north: number;
  east: number;
  south: number;
}

/** Something the audience should see happen. */
export interface News {
  cell: number;
  weight: number;
}

/** A camera in Mercator units, which are easier to average than degrees. */
export interface Shot {
  x: number;
  y: number;
  zoom: number;
}

export interface Frame {
  width: number;
  height: number;
}

export function pixelsPerUnit(zoom: number): number {
  return WORLD_PX * 2 ** zoom;
}

/** Position in the picture, in px from its top left corner. */
export function toFrame(shot: Shot, frame: Frame, x: number, y: number): [number, number] {
  const scale = pixelsPerUnit(shot.zoom);
  return [(x - shot.x) * scale + frame.width / 2, (y - shot.y) * scale + frame.height / 2];
}

export function toPose(shot: Shot, grid: Grid): CameraPose {
  const [lng, lat] = grid.toMapPoint(shot.x, shot.y);
  const round = (value: number, digits: number) => Number(value.toFixed(digits));
  return {
    center: [round(lng, 5), round(lat, 5)],
    zoom: round(shot.zoom, 3),
    bearing: 0,
    pitch: 0,
  };
}

/** The box around cells, leaving out the few furthest ones on every side. */
function boxAround(grid: Grid, cells: readonly number[], outliers: number): Box | null {
  if (cells.length === 0) return null;
  const range = (value: (cell: number) => number): [number, number] => {
    const sorted = Float64Array.from(cells, value).sort();
    const skip = Math.floor(sorted.length * outliers);
    return [sorted[skip]!, sorted[sorted.length - 1 - skip]!];
  };
  const [west, east] = range((c) => grid.centreX(c));
  const [north, south] = range((c) => grid.centreY(c));
  const half = grid.cell / 2;
  return { west: west - half, east: east + half, north: north - half, south: south + half };
}

function join(a: Box, b: Box): Box {
  return {
    west: Math.min(a.west, b.west),
    east: Math.max(a.east, b.east),
    north: Math.min(a.north, b.north),
    south: Math.max(a.south, b.south),
  };
}

function fit(box: Box, frame: Frame): Shot {
  const width = Math.max(box.east - box.west, 1e-6);
  const height = Math.max(box.south - box.north, 1e-6);
  const across = (frame.width * (1 - 2 * MARGIN.side)) / width;
  const down = (frame.height * (1 - MARGIN.top - MARGIN.bottom)) / height;
  const zoom = clamp(Math.log2(Math.min(across, down) / WORLD_PX), MIN_ZOOM, MAX_ZOOM);
  const shift = (frame.height * (MARGIN.top - MARGIN.bottom)) / 2 / pixelsPerUnit(zoom);
  return {
    x: (box.west + box.east) / 2,
    y: clamp((box.north + box.south) / 2 - shift, 0.02, 0.98),
    zoom,
  };
}

function blend(a: Shot, b: Shot, t: number): Shot {
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    zoom: a.zoom + (b.zoom - a.zoom) * t,
  };
}

export interface Theatre {
  shot: Shot;
  /** The piece of land it is about, or -1 for the whole picture. */
  landmass: number;
}

/**
 * One shot per keyframe: everything at the start and the end, and in between wherever
 * the fronts are moving. `active` lists the cells in play at each keyframe.
 */
export function planShots(
  grid: Grid,
  war: War,
  active: readonly (readonly number[])[],
  news: readonly (readonly News[])[],
  frame: Frame,
): Theatre[] {
  const everything = Array.from({ length: grid.count }, (_, c) => c);
  const whole = boxAround(grid, everything, 0.004);
  const wide = whole ? fit(whole, frame) : { x: 0.5, y: 0.4, zoom: MIN_ZOOM };
  let theatre = -1;
  /** Keyframes since the camera last crossed an ocean. */
  let dwell = 0;
  let last = wide;

  return active.map((cells, i) => {
    if (i === 0 || i === active.length - 1 || cells.length === 0) {
      last = i === 0 || i === active.length - 1 ? wide : blend(last, wide, 0.3);
      return { shot: last, landmass: -1 };
    }
    const byLandmass = new Map<number, number[]>();
    for (const c of cells) {
      const mass = war.landmass[c]!;
      const list = byLandmass.get(mass);
      if (list) list.push(c);
      else byLandmass.set(mass, [c]);
    }
    // Two theatres an ocean apart do not fit in one picture: go where the news is, but
    // not back and forth with every shot.
    dwell += 1;
    const interest = (mass: number, members: readonly number[]) => {
      const told = (news[i] ?? []).reduce(
        (sum, { cell, weight }) => sum + (war.landmass[cell] === mass ? weight : 0),
        0,
      );
      const loyalty = mass !== theatre ? 1 : dwell < 3 ? 40 : 1.6;
      return (members.length + told * 160) * loyalty;
    };
    const ranked = [...byLandmass].sort(([a, x], [b, y]) => interest(b, y) - interest(a, x));
    let box: Box | null = null;
    ranked.forEach(([mass, members], rank) => {
      const next = boxAround(grid, members, 0.03);
      if (!next) return;
      if (!box || rank === 0) {
        box = next;
        if (mass !== theatre) dwell = 0;
        theatre = mass;
        return;
      }
      const both = join(box, next);
      const grows = Math.max(
        (both.east - both.west) / (box.east - box.west),
        (both.south - both.north) / (box.south - box.north),
      );
      if (grows < 1.7) box = both;
    });
    const close = box ? fit(box, frame) : wide;
    // Never so close that the picture loses its bearings.
    const near = Math.min(close.zoom, wide.zoom + 3.2);
    const target = { ...close, zoom: wide.zoom + (near - wide.zoom) * 0.84 };
    // Creep along with a front, but do not dawdle on the way to another theatre.
    const isJump =
      Math.hypot(target.x - last.x, target.y - last.y) * pixelsPerUnit(target.zoom) >
      Math.min(frame.width, frame.height) * 0.7;
    last = blend(last, target, isJump ? 0.94 : 0.58);
    return { shot: last, landmass: theatre };
  });
}
