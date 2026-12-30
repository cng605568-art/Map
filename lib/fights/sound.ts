import type { FightCue } from "@/lib/battle/types";
import { useBattleStore } from "@/store/battleStore";
import { useWarStore } from "@/store/warStore";
import { loadSound, wireSound } from "./mix";
import { FIGHT_SCENES, fightSoundUrl } from "./scenes";

/** How far the sound may be from the picture before it is put right, in seconds. */
export const DRIFT = 0.12;
/** Changes of volume take a few hundredths of a second, or they would click. */
const EASE = 0.012;
const RELEASE = 0.1;
/** Bluetooth can take this long to be heard. More than that is a mistake of the browser. */
const MAX_LATENCY = 0.4;
/** How long to wait before the speakers are let go after a pause. */
const SLEEP_MS = 400;

/* ------------------------------------------------------------------ */
/* The speakers                                                        */
/* ------------------------------------------------------------------ */

/** Outlives the fights of one battle: a rematch asks for it before its own fights are known. */
let context: AudioContext | null = null;
let sleepTimer = 0;

/** Phones only let a page make a sound from inside a click, so call this in one. */
export function wakeSound(): void {
  const { fightSound, phase } = useBattleStore.getState();
  // A video is made in silence, and its sound is worked out separately.
  if (!fightSound || phase === "filming") return;
  window.clearTimeout(sleepTimer);
  try {
    context ??= new AudioContext();
    if (context.state !== "running") void context.resume().catch(() => undefined);
  } catch {
    // The fights are silent here.
  }
}

/** Saves the battery while nothing plays. */
function restSoon(): void {
  window.clearTimeout(sleepTimer);
  sleepTimer = window.setTimeout(() => void context?.suspend().catch(() => undefined), SLEEP_MS);
}

/** For when there is nothing left to hear. */
export function closeSound(): void {
  if (!context) return;
  window.clearTimeout(sleepTimer);
  void context?.close().catch(() => undefined);
  context = null;
}

/* ------------------------------------------------------------------ */
/* The fights                                                          */
/* ------------------------------------------------------------------ */

interface Voice {
  source: AudioBufferSourceNode;
  volume: GainNode;
  level: number;
  /** Add the time of the speakers to get the place in the file that is heard. */
  shift: number;
}

/** The sound of the fights of a battle. It follows their videos, which are muted. */
export class FightSound {
  private readonly buffers = new Map<string, AudioBuffer | null>();
  private readonly control = new AbortController();
  private readonly unsubscribe: readonly (() => void)[];
  private voice: Voice | null = null;
  /** Where the video was at the last frame. */
  private seen: number | null = null;
  private isLoading = false;

  constructor(private readonly cues: readonly FightCue[]) {
    const onVisibility = () => {
      // No more frames from here on, so nothing would tell it to stop.
      if (document.hidden) this.stop();
    };
    document.addEventListener("visibilitychange", onVisibility);
    this.unsubscribe = [
      () => document.removeEventListener("visibilitychange", onVisibility),
      // Play and the switch are both pressed, and this still runs inside that click.
      useWarStore.subscribe(
        (s) => s.playback.status === "playing",
        (isPlaying) => (isPlaying ? wakeSound() : restSoon()),
      ),
      useBattleStore.subscribe((s, before) => {
        if (s.fightSound === before.fightSound) return;
        if (!s.fightSound) return this.stop();
        wakeSound();
        void this.load();
      }),
    ];
  }

  /** One after the other, in the order in which they are wanted. Nobody waits for it. */
  async load(): Promise<void> {
    if (this.isLoading) return;
    this.isLoading = true;
    for (const { scene } of this.cues) {
      const url = fightSoundUrl(scene);
      if (this.buffers.has(url)) continue;
      if (!useBattleStore.getState().fightSound || this.control.signal.aborted) break;
      this.buffers.set(url, await loadSound(url, this.control.signal));
    }
    this.isLoading = false;
  }

  /** Called for every frame of a fight, with where its video is and how loud it should be. */
  follow(cue: FightCue, at: number, level: number, speed: number): void {
    const buffer = this.buffers.get(fightSoundUrl(cue.scene));
    const { fightSound } = useBattleStore.getState();
    if (!fightSound || !buffer || speed !== 1 || context?.state !== "running") {
      this.stop();
      return;
    }
    const isMoving = this.seen !== null && at !== this.seen;
    this.seen = at;
    // A video that got stuck, or the two clocks drifting apart.
    if (this.voice && Math.abs(context.currentTime + this.voice.shift - at) > DRIFT) this.fadeOut();
    if (!this.voice) {
      // It begins with the picture, which takes a moment to get going.
      if (!isMoving) return;
      this.voice = this.start(context, buffer, cue, at);
    }
    if (this.voice.level === level) return;
    this.voice.level = level;
    this.voice.volume.gain.setTargetAtTime(level, context.currentTime, EASE);
  }

  private start(speakers: AudioContext, buffer: AudioBuffer, cue: FightCue, at: number): Voice {
    const { source, volume } = wireSound(speakers, buffer, cue.isMirrored);
    const now = speakers.currentTime;
    // What starts now is heard a little later. Not known in every browser.
    const latency = Math.min(MAX_LATENCY, speakers.outputLatency || speakers.baseLatency || 0);
    const offset = at + latency;
    source.onended = () => volume.disconnect();
    // It ends by itself should nobody stop it.
    source.start(now, offset, Math.max(0, FIGHT_SCENES[cue.scene].to + DRIFT - offset));
    return { source, volume, level: 0, shift: at - now };
  }

  private fadeOut(): void {
    if (!this.voice || !context) return;
    const { source, volume } = this.voice;
    this.voice = null;
    volume.gain.setTargetAtTime(0, context.currentTime, EASE);
    source.stop(context.currentTime + RELEASE);
  }

  /** Silence. `follow` takes it up again. */
  stop(): void {
    this.fadeOut();
    this.seen = null;
  }

  dispose(): void {
    this.stop();
    this.control.abort();
    for (const off of this.unsubscribe) off();
    this.buffers.clear();
  }
}
