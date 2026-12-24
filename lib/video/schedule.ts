import { timelineDuration, timeToPosition } from "@/lib/playbackEngine";
import type { Keyframe } from "@/types/war";

/** Time to take in who is fighting whom, and to read who won. */
const OPENING_SECONDS = 1.2;
const ENDING_SECONDS = 2.8;

/** Which moment of a war each frame of its video shows. */
export class Schedule {
  readonly frames: number;
  readonly seconds: number;

  constructor(
    private readonly keyframes: readonly Keyframe[],
    readonly fps: number,
  ) {
    const wanted = OPENING_SECONDS + timelineDuration(keyframes) / 1000 + ENDING_SECONDS;
    this.frames = Math.max(1, Math.round(wanted * fps));
    this.seconds = this.frames / fps;
  }

  secondsAt(frame: number): number {
    return frame / this.fps;
  }

  /** A place on the timeline of the war. It rests on the first and on the last one. */
  positionAt(frame: number): number {
    return timeToPosition(this.keyframes, (this.secondsAt(frame) - OPENING_SECONDS) * 1000);
  }
}
