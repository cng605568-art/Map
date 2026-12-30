import {
  type AudioCodec,
  AudioBufferSource,
  canEncodeAudio,
  Mp4OutputFormat,
  NullTarget,
  Output,
} from "mediabunny";
import { loadSound, SOUND_RATE, soundCurve, soundSpan, wireSound } from "@/lib/fights/mix";
import { fightSoundUrl } from "@/lib/fights/scenes";
import type { FightStop } from "./schedule";

/*
 * The sound of a video: silence, and the fights in their places. Uses the same library as the
 * encoder, so only ever import this with `import()`.
 */

/** AAC plays everywhere. Opus is for browsers that cannot write it, such as Chrome on Linux. */
const CODECS = ["aac", "opus"] as const satisfies readonly AudioCodec[];
const SOUND = { numberOfChannels: 2, sampleRate: SOUND_RATE, bitrate: 160_000 } as const;
const TRIAL_LIMIT_MS = 4000;
/** An encoder makes 47 to 50 packets a second. Room for twice that costs next to nothing. */
const PACKETS_PER_SECOND = 100;
/** The sound is this far ahead of the pictures, so that they never wait for it in memory. */
const AHEAD_SECONDS = 1;

/** Like the pictures, it has to be seen to work: some phones only claim that it does. */
async function tryOut(codec: AudioCodec): Promise<boolean> {
  const source = new AudioBufferSource({ codec, bitrate: SOUND.bitrate });
  const output = new Output({ format: new Mp4OutputFormat(), target: new NullTarget() });
  output.addAudioTrack(source);
  let timer = 0;
  const limit = new Promise<never>((_, reject) => {
    timer = window.setTimeout(() => reject(new Error("The encoder hangs.")), TRIAL_LIMIT_MS);
  });
  const run = async () => {
    await output.start();
    await source.add(new AudioBuffer({ ...SOUND, length: SOUND_RATE / 4 }));
    await output.finalize();
  };
  try {
    await Promise.race([run(), limit]);
    return true;
  } catch {
    void output.cancel().catch(() => undefined);
    return false;
  } finally {
    window.clearTimeout(timer);
  }
}

async function chooseCodec(): Promise<AudioCodec | null> {
  for (const codec of CODECS) {
    const isClaimed = await canEncodeAudio(codec, SOUND).catch(() => false);
    if (isClaimed && (await tryOut(codec))) return codec;
  }
  return null;
}

async function mix(
  stops: readonly FightStop[],
  seconds: number,
  signal: AbortSignal,
): Promise<AudioBuffer | null> {
  const urls = [...new Set(stops.map(({ cue }) => fightSoundUrl(cue.scene)))];
  const loaded = await Promise.all(
    urls.map(async (url) => [url, await loadSound(url, signal)] as const),
  );
  signal.throwIfAborted();
  const sounds = new Map(loaded);
  if (![...sounds.values()].some(Boolean)) return null;
  const context = new OfflineAudioContext(2, Math.ceil(seconds * SOUND_RATE), SOUND_RATE);
  for (const { cue, from } of stops) {
    const sound = sounds.get(fightSoundUrl(cue.scene));
    if (!sound) continue;
    const { after, offset, length } = soundSpan(cue.scene);
    const { source, volume } = wireSound(context, sound, cue.isMirrored);
    volume.gain.setValueCurveAtTime(soundCurve(cue.scene), from + after, length);
    source.start(from + after, offset, length);
  }
  return context.startRendering();
}

/** The whole sound of one video, written bit by bit along with the pictures. */
export class Soundtrack {
  readonly source: AudioBufferSource;
  /** For the index of the file, which gets its place before anything is written. */
  readonly maximumPacketCount: number;
  /** Samples written so far. */
  private written = 0;

  private constructor(private readonly sound: AudioBuffer, codec: AudioCodec) {
    this.source = new AudioBufferSource({ codec, bitrate: SOUND.bitrate });
    this.maximumPacketCount = Math.ceil((sound.duration + 1) * PACKETS_PER_SECOND);
  }

  /** Null when there is nothing to hear or no way to write it: the video is silent then. */
  static async create(
    stops: readonly FightStop[],
    seconds: number,
    signal: AbortSignal,
  ): Promise<Soundtrack | null> {
    if (stops.length === 0) return null;
    try {
      const codec = await chooseCodec();
      const sound = codec && (await mix(stops, seconds, signal));
      return sound ? new Soundtrack(sound, codec) : null;
    } catch {
      return null;
    }
  }

  /** Writes what belongs to the pictures up to this second, one second at a time. */
  async writeUntil(seconds: number): Promise<void> {
    const { sound } = this;
    while (this.written < sound.length && this.written / SOUND_RATE < seconds + AHEAD_SECONDS) {
      const from = this.written;
      const length = Math.min(SOUND_RATE, sound.length - from);
      this.written += length;
      const part = new AudioBuffer({ ...SOUND, length });
      for (let side = 0; side < SOUND.numberOfChannels; side += 1) {
        part.copyToChannel(sound.getChannelData(side).subarray(from, from + length), side);
      }
      await this.source.add(part);
    }
  }
}
