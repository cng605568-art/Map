import type { FightCue } from "@/lib/battle/types";
import type { Interludes } from "@/lib/playbackEngine";
import { clamp } from "@/lib/utils";
import { loadFlag } from "@/lib/video/flagImages";
import type { CameraPose, Faction, Flag } from "@/types/war";
import { divePose } from "./camera";
import { FightPainter, flagCloth } from "./painter";
import { FIGHT_SCENES, FIGHT_STARTS, fightMoment, fightSeconds, fightUrl } from "./scenes";
import { FightSound } from "./sound";
import { fightStage } from "./stage";

/** Wide enough for any screen that is not a wall. */
const PICTURE_WIDTH = 1600;
const PICTURE_WIDTH_TOUCH = 1280;
/** A video that has not moved for this long will not go on. */
const STALL_MS = 2500;
/** How far the clock may run from the video, in seconds. */
const LAG = 0.1;

const HAVE_CURRENT_DATA = 2;

type Cloths = readonly [winner: HTMLCanvasElement, loser: HTMLCanvasElement];

/** All that a fight needs of a side: what to colour a flag with that has no picture. */
export type Side = Pick<Faction, "fill">;

export async function clothsFor(cue: FightCue, factions: readonly Side[]): Promise<Cloths> {
  const cloth = async ({ side, flag }: { side: number; flag: Flag }) =>
    flagCloth(await loadFlag(flag), factions[side]?.fill ?? "#475569");
  return Promise.all([cloth(cue.winner), cloth(cue.loser)]);
}

interface Reel {
  video: HTMLVideoElement;
  isReady: boolean;
}

interface Running {
  cue: FightCue;
  reel: Reel;
  /** On screen so far, with the way there. */
  seconds: number;
  isOver: boolean;
  /** Where the video was last seen, and for how long it has been there. */
  seen: number;
  idleMs: number;
}

/** Plays the fights of a battle over the map, as part of its timeline. */
export class FightShow implements Interludes {
  readonly positions: readonly number[];
  /** Resolves once the first fight can begin, or is known not to. */
  readonly ready: Promise<void>;
  private readonly reels = new Map<string, Reel>();
  private readonly urls: string[] = [];
  private readonly cloths = new Map<FightCue, Cloths>();
  private readonly control = new AbortController();
  private readonly sound: FightSound;
  private painter: FightPainter | null = null;
  private now: Running | null = null;

  constructor(private readonly cues: readonly FightCue[], factions: readonly Side[]) {
    this.positions = cues.map(({ position }) => position);
    const isTouch = window.matchMedia("(pointer: coarse)").matches;
    this.painter = FightPainter.create(isTouch ? PICTURE_WIDTH_TOUCH : PICTURE_WIDTH);
    this.sound = new FightSound(cues);
    // Without frames nobody would stop the video at the end of its scene.
    document.addEventListener(
      "visibilitychange",
      () => {
        if (document.hidden) this.hold();
      },
      { signal: this.control.signal },
    );
    const flags = cues.map(async (cue) => {
      this.cloths.set(cue, await clothsFor(cue, factions));
    });
    this.ready = new Promise((resolve) => {
      if (!this.painter) return resolve();
      const first = () => void Promise.resolve(flags[0]).finally(resolve);
      void this.load(first).finally(first);
      void this.sound.load();
    });
  }

  /** One after the other, in the order in which they are wanted. */
  private async load(onFirst: () => void): Promise<void> {
    for (const { scene } of this.cues) {
      const url = fightUrl(scene);
      if (this.reels.has(url)) continue;
      const video = document.createElement("video");
      video.muted = true;
      video.playsInline = true;
      video.preload = "auto";
      const reel: Reel = { video, isReady: false };
      this.reels.set(url, reel);
      try {
        const response = await fetch(url, { signal: this.control.signal });
        if (!response.ok) throw new Error(`No ${url}.`);
        const local = URL.createObjectURL(await response.blob());
        this.urls.push(local);
        video.src = local;
        await new Promise<void>((resolve, reject) => {
          video.oncanplay = () => resolve();
          video.onerror = () => reject(new Error("This browser cannot play the fights."));
        });
        // Some phones decode nothing before the first go.
        await video.play();
        video.pause();
        reel.isReady = true;
        this.cueUp();
      } catch {
        // The war goes on without it.
      }
      onFirst();
      if (this.control.signal.aborted) return;
    }
  }

  /** Has the start of the next fight at hand, so that it does not begin with a wait. */
  private cueUp(after = -1): void {
    if (this.now) return;
    for (const { scene, position } of this.cues) {
      const reel = this.reels.get(fightUrl(scene));
      if (position <= after || !reel?.isReady) continue;
      const { from } = FIGHT_SCENES[scene];
      if (Math.abs(reel.video.currentTime - from) > 0.02) reel.video.currentTime = from + 0.001;
      return;
    }
  }

  begin(index: number): boolean {
    const cue = this.cues[index];
    const reel = cue && this.reels.get(fightUrl(cue.scene));
    const cloths = cue && this.cloths.get(cue);
    const { host } = fightStage.getState();
    if (!cue || !reel?.isReady || !cloths || !this.painter || !host) return false;
    reel.video.pause();
    reel.video.currentTime = FIGHT_SCENES[cue.scene].from + 0.001;
    this.painter.setFlags(cloths);
    this.now = { cue, reel, seconds: 0, isOver: false, seen: -1, idleMs: 0 };
    host.style.opacity = "0";
    if (this.painter.canvas.parentElement !== host) host.prepend(this.painter.canvas);
    fightStage.setState({ cue });
    return true;
  }

  advance(elapsedMs: number, speed: number): boolean {
    const { now, painter } = this;
    if (!now || !painter) return false;
    const { cue, reel } = now;
    const { video } = reel;
    const { from, to } = FIGHT_SCENES[cue.scene];
    now.seconds += elapsedMs / 1000;
    if (now.seconds >= FIGHT_STARTS && !now.isOver) {
      if (video.ended || video.currentTime >= to - 0.04) {
        now.isOver = true;
        // It may have run on for a while between two frames.
        now.seconds = Math.max(now.seconds, FIGHT_STARTS + (to - from) - LAG);
        video.pause();
        this.sound.stop();
      } else {
        video.playbackRate = speed;
        if (video.paused) void video.play().catch(() => undefined);
        // The video keeps the time, so that it is not cut short when it stutters.
        const played = FIGHT_STARTS + Math.max(0, video.currentTime - from);
        now.seconds = clamp(now.seconds, played - LAG, played + LAG);
        now.idleMs = video.currentTime === now.seen ? now.idleMs + elapsedMs / speed : 0;
        now.seen = video.currentTime;
        const { cover } = fightMoment(cue.scene, now.seconds);
        this.sound.follow(cue, video.currentTime, cover, speed);
        if (now.idleMs > STALL_MS) return false;
      }
    }
    this.show();
    return now.seconds < fightSeconds(cue.scene);
  }

  private show(): void {
    const { now, painter } = this;
    const { host } = fightStage.getState();
    if (!now || !painter || !host) return;
    const { cover, scale } = fightMoment(now.cue.scene, now.seconds);
    host.style.opacity = String(cover);
    if (cover === 0 || now.reel.video.readyState < HAVE_CURRENT_DATA) return;
    painter.draw(now.reel.video, {
      isMirrored: now.cue.isMirrored,
      scale,
      seed: Math.round(now.seconds * 24),
    });
  }

  hold(): void {
    this.sound.stop();
    this.now?.reel.video.pause();
  }

  end(): void {
    if (!this.now) return;
    const { cue, reel } = this.now;
    reel.video.pause();
    this.sound.stop();
    this.now = null;
    const { host } = fightStage.getState();
    if (host) host.style.opacity = "0";
    fightStage.setState({ cue: null });
    this.cueUp(cue.position);
  }

  poseAt(pose: CameraPose): CameraPose {
    if (!this.now) return pose;
    const { cue, seconds } = this.now;
    return divePose(pose, cue, fightMoment(cue.scene, seconds));
  }

  dispose(): void {
    this.end();
    this.control.abort();
    this.sound.dispose();
    for (const { video } of this.reels.values()) {
      video.removeAttribute("src");
      video.load();
    }
    for (const url of this.urls) URL.revokeObjectURL(url);
    this.painter?.canvas.remove();
    this.painter?.dispose();
    this.painter = null;
  }
}
