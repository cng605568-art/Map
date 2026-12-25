import type { BattleStamp, FactionId, Flag, TroopMarker } from "@/types/war";

/*
 * What the conquest layer draws: land that changes hands continuously, worked out per
 * pixel on every frame instead of as a series of ready-made shapes.
 *
 * All places are in Web Mercator, 0..1 across the world, y running south. x may leave
 * that range where a war spans the date line.
 */

/** Triangles, counted from `origin` so that single precision is enough at any zoom. */
export interface Mesh {
  origin: [x: number, y: number];
  points: Float32Array<ArrayBuffer>;
  triangles: Uint32Array<ArrayBuffer>;
  west: number;
  east: number;
}

/** Squares of land that change hands, in order. */
export interface Flips {
  tick: Float32Array<ArrayBuffer>;
  cell: Int32Array<ArrayBuffer>;
  from: Uint8Array<ArrayBuffer>;
  to: Uint8Array<ArrayBuffer>;
}

export interface FilmGrid {
  /** North-west corner. */
  x: number;
  y: number;
  /** Side of a square. */
  cell: number;
  width: number;
  height: number;
}

/** Something that moves along with the war, sampled evenly over a stretch of the timeline. */
export interface Track<M> {
  marker: M;
  /** Timeline position of the first sample, and the distance between two. */
  start: number;
  step: number;
  /** x, y, rotation and value of each sample. The value of a stamp is its scale. */
  samples: Float64Array<ArrayBuffer>;
}

/**
 * A whole war. Every spot belongs to the side whose home it is until the squares around
 * it say otherwise, so coasts and quiet borders keep the exact shape of the countries.
 */
export interface WarFilm {
  kind: "war";
  sides: FactionId[];
  grid: FilmGrid;
  /** Home land of each side. */
  lands: Mesh[];
  /** Side each cell belongs to at the start. */
  home: Uint8Array<ArrayBuffer>;
  /**
   * The squares looked at for each home, as home * width * height + square, and the cell
   * each of them stands for. They reach a little past the land, so that a front runs
   * straight on over a border or a coast before it is cut off there.
   */
  squares: Int32Array<ArrayBuffer>;
  cells: Int32Array<ArrayBuffer>;
  flips: Flips;
  /** How long it takes to watch at normal speed. */
  seconds: number;
  /** Tick of the war at each keyframe. */
  ticks: number[];
  /** Camera at each keyframe: x, y and zoom. */
  shots: [x: number, y: number, zoom: number][];
  troops: Track<TroopMarker>[];
  stamps: Track<BattleStamp>[];
  /** The armies along the fronts, and the flags that they carry. */
  units: UnitTrack[];
  flags: Flag[];
}

/** The way of one flag unit, evenly sampled over the timeline. */
export interface UnitTrack {
  /** Index into `flags`. */
  flag: number;
  /** Position on the timeline of the first sample, and from one to the next. */
  start: number;
  step: number;
  /** x and y across the world, per sample. */
  points: Float64Array<ArrayBuffer>;
}

/** When a front reaches each place, 0..1 over the transition. */
export interface ArrivalField {
  /** Place of the first sample and the distance between two; rows run south. */
  x: number;
  y: number;
  step: number;
  width: number;
  height: number;
  value: Float32Array<ArrayBuffer>;
}

/** Land that goes from one owner to another during a transition. */
export interface MovingLand {
  from: FactionId | null;
  to: FactionId | null;
  mesh: Mesh;
  /** Index into `fields`, or null when it falls all at once, at `flipAt`. */
  field: number | null;
  flipAt: number;
}

/** One transition between two keyframes. */
export interface AdvanceFilm {
  kind: "advance";
  still: { owner: FactionId; mesh: Mesh }[];
  moving: MovingLand[];
  fields: ArrivalField[];
}

export type Film = WarFilm | AdvanceFilm;
