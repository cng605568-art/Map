import type { FightCue } from "@/lib/battle/types";
import { FightShow, type Side } from "./show";

/*
 * Plays a bout against the clock. In a battle the timeline of the map drives the fights;
 * here there is no map, so this does.
 */

/** Longest wait for a fight that is still loading before it is left out. */
const WAIT_MS = 12_000;
/** A tab that was out of sight must not jump ahead when it comes back. */
const MAX_STEP_MS = 100;

export interface BoutEvents {
  /** A fight comes on. */
  onRound(index: number): void;
  onEnd(): void;
  /** None of the fights could be shown. */
  onFail(): void;
}

export class BoutPlayer {
  private readonly show: FightShow;
  private request = 0;
  private last: number | null = null;
  /** The fight that is on, or the one that comes next. */
  private index = 0;
  private isOn = false;
  private isPaused = false;
  private isDone = false;
  private waitedMs = 0;
  private shown = 0;

  constructor(
    private readonly cues: readonly FightCue[],
    sides: readonly Side[],
    private readonly events: BoutEvents,
  ) {
    this.show = new FightShow(cues, sides);
    void this.show.ready.then(() => {
      if (!this.isDone) this.request = requestAnimationFrame(this.tick);
    });
  }

  private readonly tick = (now: number): void => {
    const elapsed = this.last === null ? 0 : Math.min(MAX_STEP_MS, now - this.last);
    this.last = now;
    this.request = requestAnimationFrame(this.tick);
    if (this.isPaused) return;
    if (this.isOn) {
      if (!this.show.advance(elapsed, 1)) this.leave();
      return;
    }
    if (this.index >= this.cues.length) return this.finish();
    if (this.show.begin(this.index)) {
      this.isOn = true;
      this.shown += 1;
      this.waitedMs = 0;
      this.events.onRound(this.index);
      return;
    }
    this.waitedMs += elapsed;
    if (this.waitedMs > WAIT_MS) {
      this.waitedMs = 0;
      this.index += 1;
    }
  };

  private leave(): void {
    this.isOn = false;
    this.show.end();
    this.index += 1;
  }

  private finish(): void {
    this.isDone = true;
    cancelAnimationFrame(this.request);
    if (this.shown > 0) this.events.onEnd();
    else this.events.onFail();
  }

  pause(): void {
    this.isPaused = true;
    this.show.hold();
  }

  resume(): void {
    this.isPaused = false;
  }

  /** On to the next fight, or to the end. */
  skip(): void {
    if (this.isDone) return;
    if (this.isOn) this.leave();
    this.isPaused = false;
  }

  dispose(): void {
    this.isDone = true;
    cancelAnimationFrame(this.request);
    this.show.dispose();
  }
}
