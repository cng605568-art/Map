import { FIGHT_SCENES, FIGHT_STARTS, type FightSceneId, fightMoment } from "./scenes";

/* What the sound of a fight is like, the same live and in a video. */

export const SOUND_RATE = 48_000;
/** Steps of a fade, in a second. */
const CURVE_RATE = 100;

export interface SoundSpan {
  /** How long after the beginning of the fight it is heard: with the picture, not the dive. */
  after: number;
  /** The part of the file, in seconds. */
  offset: number;
  length: number;
}

export function soundSpan(id: FightSceneId): SoundSpan {
  const { from, to } = FIGHT_SCENES[id];
  return { after: FIGHT_STARTS, offset: from, length: to - from };
}

/** How loud it is over its whole span: as much as the fight covers the map. */
export function soundCurve(id: FightSceneId): Float32Array<ArrayBuffer> {
  const { after, length } = soundSpan(id);
  const steps = Math.round(length * CURVE_RATE);
  return Float32Array.from(
    { length: steps + 1 },
    (_, i) => fightMoment(id, after + (i / steps) * length).cover,
  );
}

/** Null when it is not there or cannot be played. Needs no permission to make a sound. */
export async function loadSound(url: string, signal: AbortSignal): Promise<AudioBuffer | null> {
  try {
    const response = await fetch(url, { signal });
    if (!response.ok) return null;
    const decoder = new OfflineAudioContext(2, 1, SOUND_RATE);
    return await decoder.decodeAudioData(await response.arrayBuffer());
  } catch {
    return null;
  }
}

/** A silent source and what turns it up. Left and right swap along with a mirrored picture. */
export function wireSound(
  context: BaseAudioContext,
  buffer: AudioBuffer,
  isMirrored: boolean,
): { source: AudioBufferSourceNode; volume: GainNode } {
  const source = context.createBufferSource();
  source.buffer = buffer;
  const volume = context.createGain();
  volume.gain.value = 0;
  if (isMirrored && buffer.numberOfChannels === 2) {
    const sides = context.createChannelSplitter(2);
    const swapped = context.createChannelMerger(2);
    source.connect(sides);
    sides.connect(swapped, 0, 1);
    sides.connect(swapped, 1, 0);
    swapped.connect(volume);
  } else {
    source.connect(volume);
  }
  volume.connect(context.destination);
  return { source, volume };
}
