import {
  BufferTarget,
  canEncodeVideo,
  CanvasSource,
  Mp4OutputFormat,
  NullTarget,
  Output,
} from "mediabunny";
import { VideoError, type VideoOptions, type VideoPlan, videoPlans } from "./format";
import type { Soundtrack } from "./soundtrack";

/*
 * Turns pictures on a canvas into an MP4 file, with the encoder that the browser has. Large,
 * and of no use before the first video, so only ever import this with `import()`.
 */

const KEY_FRAME_SECONDS = 2;
/** Enough for an encoder to show that it means it when it says that it can do this. */
const TRIAL_FRAMES = 4;
const TRIAL_LIMIT_MS = 6000;

function settingsFor(plan: VideoPlan) {
  return {
    codec: plan.codec,
    bitrate: plan.bitrate,
    fullCodecString: plan.codecString,
    keyFrameInterval: KEY_FRAME_SECONDS,
    latencyMode: "quality",
  } as const;
}

async function isClaimed(plan: VideoPlan): Promise<boolean> {
  if (plan.codecString) {
    const { supported } = await VideoEncoder.isConfigSupported({
      codec: plan.codecString,
      width: plan.width,
      height: plan.height,
      bitrate: plan.bitrate,
      framerate: plan.fps,
    });
    return supported === true;
  }
  return canEncodeVideo(plan.codec, {
    width: plan.width,
    height: plan.height,
    bitrate: plan.bitrate,
  });
}

/** Some phones claim to support a size and fail at the first picture, so this has a go. */
async function tryOut(plan: VideoPlan): Promise<boolean> {
  const canvas = document.createElement("canvas");
  canvas.width = plan.width;
  canvas.height = plan.height;
  const context = canvas.getContext("2d");
  if (!context) return false;
  let packets = 0;
  const source = new CanvasSource(canvas, {
    ...settingsFor(plan),
    onEncodedPacket: () => {
      packets += 1;
    },
  });
  const output = new Output({ format: new Mp4OutputFormat(), target: new NullTarget() });
  output.addVideoTrack(source, { frameRate: plan.fps });
  let timer = 0;
  const limit = new Promise<never>((_, reject) => {
    timer = window.setTimeout(() => reject(new Error("The encoder hangs.")), TRIAL_LIMIT_MS);
  });
  const run = async () => {
    await output.start();
    for (let i = 0; i < TRIAL_FRAMES; i += 1) {
      context.fillStyle = i % 2 ? "#40618a" : "#8a4040";
      context.fillRect(i * 40, 0, plan.width / 2, plan.height);
      await source.add(i / plan.fps, 1 / plan.fps);
    }
    await output.finalize();
  };
  try {
    await Promise.race([run(), limit]);
    return packets === TRIAL_FRAMES;
  } catch {
    void output.cancel().catch(() => undefined);
    return false;
  } finally {
    window.clearTimeout(timer);
  }
}

const chosen = new Map<string, VideoPlan>();

/** The best size and format that this device really can write. */
export async function choosePlan(options: VideoOptions): Promise<VideoPlan> {
  const key = `${options.quality}/${options.fps}`;
  const known = chosen.get(key);
  if (known) return known;
  for (const plan of videoPlans(options)) {
    const isClaim = await isClaimed(plan).catch(() => false);
    if (!isClaim || !(await tryOut(plan))) continue;
    chosen.set(key, plan);
    return plan;
  }
  throw new VideoError("This browser has no way to write a video. Try it in Chrome or Edge.");
}

/** Writes one video, frame by frame, from whatever is on its canvas. */
export class VideoWriter {
  private constructor(
    private readonly source: CanvasSource,
    private readonly output: Output,
    private readonly read: () => ArrayBuffer | null,
    private readonly fps: number,
    private readonly soundtrack: Soundtrack | null,
  ) {}

  static async open(
    canvas: HTMLCanvasElement,
    plan: VideoPlan,
    frames: number,
    soundtrack: Soundtrack | null,
  ): Promise<VideoWriter> {
    const target = new BufferTarget();
    const source = new CanvasSource(canvas, settingsFor(plan));
    const output = new Output({
      // The index goes first, where players and websites look for it, without holding
      // the whole video in memory twice.
      format: new Mp4OutputFormat({ fastStart: "reserve" }),
      target,
    });
    output.addVideoTrack(source, { frameRate: plan.fps, maximumPacketCount: frames });
    if (soundtrack) {
      const { source: sound, maximumPacketCount } = soundtrack;
      output.addAudioTrack(sound, { maximumPacketCount });
    }
    await output.start();
    return new VideoWriter(source, output, () => target.buffer, plan.fps, soundtrack);
  }

  /** Resolves once there is room for the next frame. */
  async add(frame: number): Promise<void> {
    const seconds = frame / this.fps;
    await Promise.all([
      this.source.add(seconds, 1 / this.fps),
      this.soundtrack?.writeUntil(seconds),
    ]);
  }

  async finish(): Promise<Blob> {
    await this.output.finalize();
    const buffer = this.read();
    if (!buffer) throw new VideoError("The video came out empty. Try it once more.");
    return new Blob([buffer], { type: "video/mp4" });
  }

  cancel(): void {
    void this.output.cancel().catch(() => undefined);
  }
}
