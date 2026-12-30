import type { FightCue } from "@/lib/battle/types";
import { fightSeconds } from "@/lib/fights/scenes";
import { positionToTime, timelineDuration, timeToPosition } from "@/lib/playbackEngine";
import type { Keyframe } from "@/types/war";

/** Time to take in who is fighting whom, and to read who won. */
const OPENING_SECONDS = 1.2;
const ENDING_SECONDS = 2.8;

export interface Moment {
  /** A place on the timeline of the war. */
  position: number;
  /** The fight for which the war stands still, and for how long it has been on. */
  fight: { cue: FightCue; seconds: number } | null;
}

/** A fight and when it is on, in seconds of the video. */
export interface FightStop {
  cue: FightCue;
  from: number;
  to: number;
}

/** Which moment of a war each frame of its video shows. */
export class Schedule {
  readonly frames: number;
  readonly seconds: number;
  /** What the war stands still for, in order. */
  readonly stops: readonly FightStop[];

  constructor(
    private readonly keyframes: readonly Keyframe[],
    readonly fps: number,
    fights: readonly FightCue[] = [],
  ) {
    let added = 0;
    this.stops = fights.map((cue) => {
      const from = OPENING_SECONDS + positionToTime(keyframes, cue.position) / 1000 + added;
      const length = fightSeconds(cue.scene);
      added += length;
      return { cue, from, to: from + length };
    });
    const wanted = OPENING_SECONDS + timelineDuration(keyframes) / 1000 + added + ENDING_SECONDS;
    this.frames = Math.max(1, Math.round(wanted * fps));
    this.seconds = this.frames / fps;
  }

  secondsAt(frame: number): number {
    return frame / this.fps;
  }

  momentAt(frame: number): Moment {
    const seconds = this.secondsAt(frame);
    let spent = 0;
    for (const { cue, from, to } of this.stops) {
      if (seconds < from) break;
      if (seconds < to) return { position: cue.position, fight: { cue, seconds: seconds - from } };
      spent += to - from;
    }
    const time = (seconds - spent - OPENING_SECONDS) * 1000;
    return { position: timeToPosition(this.keyframes, time), fight: null };
  }

  /** Where the war is. It rests on the first and on the last keyframe. */
  positionAt(frame: number): number {
    return this.momentAt(frame).position;
  }
}
