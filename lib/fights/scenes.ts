/*
 * The fights that the map zooms into. They were filmed in Blender without any flags; where the
 * flags go is written into the same video, below the picture (see `painter.ts`).
 */

export type FightKind = "infantry" | "tanks" | "bombing" | "finale";

export interface FightScene {
  /** Name of its video in `public/fights`. */
  file: string;
  kind: FightKind;
  /** The part of the video that it is, in seconds. */
  from: number;
  to: number;
}

const FPS = 30;
const frames = (file: string, kind: FightKind, from: number, to: number): FightScene => ({
  file,
  kind,
  from: from / FPS,
  to: to / FPS,
});

/** In all of them the winner comes from the left. */
export const FIGHT_SCENES = {
  assault: frames("assault", "infantry", 0, 236),
  defence: frames("defence", "infantry", 0, 224),
  duel: frames("armour", "tanks", 58, 236),
  bombing: frames("armour", "bombing", 196, 390),
  finale: frames("armour", "finale", 0, 390),
} as const satisfies Record<string, FightScene>;

export type FightSceneId = keyof typeof FIGHT_SCENES;

export const FIGHT_FPS = FPS;

export function fightUrl(id: FightSceneId): string {
  return `/fights/${FIGHT_SCENES[id].file}-1.mp4`;
}

/** Runs along with the video, second for second. In stereo, with the winner on the left. */
export function fightSoundUrl(id: FightSceneId): string {
  return `/fights/${FIGHT_SCENES[id].file}-1.mp3`;
}

/* ------------------------------------------------------------------ */
/* From the map into the fight and back                                */
/* ------------------------------------------------------------------ */

/** The map dives for this long, and the fight comes in over the second half of it. */
const DIVE = 0.95;
export const FIGHT_STARTS = 0.5;
const COVER_TO = 0.9;
/** The fight fades while the map comes back up. */
const UNCOVER = 0.5;
const RISE = 0.9;
/** How much closer the map gets, in zoom levels. */
const DIVE_ZOOM = 2.6;
const RISE_ZOOM = 0.55;

export interface FightMoment {
  /** Where in the video, in seconds. */
  at: number;
  /** How much of the map the fight covers, 0..1. */
  cover: number;
  /** The fight is a little larger while it comes in, so that the dive goes on. */
  scale: number;
  /** How far the map is on its way to the place of the fight, 0..1, and how much closer. */
  approach: number;
  zoom: number;
}

function smooth(value: number): number {
  const v = Math.min(1, Math.max(0, value));
  return v * v * (3 - 2 * v);
}

/** Length of a fight on screen, with the way there and back. */
export function fightSeconds(id: FightSceneId): number {
  const { from, to } = FIGHT_SCENES[id];
  return FIGHT_STARTS + (to - from) - UNCOVER + RISE;
}

export function fightMoment(id: FightSceneId, seconds: number): FightMoment {
  const { from, to } = FIGHT_SCENES[id];
  const ends = FIGHT_STARTS + (to - from);
  const leaving = ends - UNCOVER;
  const at = Math.min(to - 0.5 / FPS, Math.max(from, from + seconds - FIGHT_STARTS));
  if (seconds < leaving) {
    const dive = Math.min(1, Math.max(0, seconds / DIVE));
    return {
      at,
      cover: smooth((seconds - FIGHT_STARTS) / (COVER_TO - FIGHT_STARTS)),
      scale: 1 + 0.16 * (1 - smooth((seconds - FIGHT_STARTS) / 0.9)),
      approach: smooth(dive * 1.15),
      // Faster and faster, as when falling.
      zoom: DIVE_ZOOM * dive * dive,
    };
  }
  const rise = smooth((seconds - leaving) / RISE);
  return {
    at,
    cover: 1 - smooth((seconds - leaving) / UNCOVER),
    scale: 1,
    approach: 0,
    zoom: RISE_ZOOM * (1 - rise),
  };
}
