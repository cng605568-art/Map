import { ALL_FORMATS, BlobSource, CanvasSink, Input, type WrappedCanvas } from "mediabunny";
import type { FightCue } from "@/lib/battle/types";
import type { Faction } from "@/types/war";
import { FightPainter } from "./painter";
import { FIGHT_FPS, FIGHT_SCENES, fightMoment, fightUrl } from "./scenes";
import { clothsFor } from "./show";

/*
 * The fights for a video of a battle: picture by picture instead of against the clock.
 * Large, and of no use before the first video, so only ever import this with `import()`.
 */

type Cloths = Awaited<ReturnType<typeof clothsFor>>;

/** Reads one scene from beginning to end. */
class SceneReader {
  private readonly frames: AsyncGenerator<WrappedCanvas, void, unknown>;
  private now: WrappedCanvas | null = null;
  private next: WrappedCanvas | null = null;

  constructor(sink: CanvasSink, from: number, to: number) {
    this.frames = sink.canvases(from + 0.2 / FIGHT_FPS, to);
  }

  /** The picture at a time that never goes back. */
  async at(seconds: number): Promise<HTMLCanvasElement | OffscreenCanvas | null> {
    this.next ??= await this.read();
    this.now ??= this.next;
    while (this.next && this.next.timestamp <= seconds + 1e-3) {
      this.now = this.next;
      this.next = await this.read();
    }
    return this.now?.canvas ?? null;
  }

  private async read(): Promise<WrappedCanvas | null> {
    return (await this.frames.next()).value ?? null;
  }

  close(): void {
    void this.frames.return().catch(() => undefined);
  }
}

export class FightFilm {
  private reader: { cue: FightCue; reader: SceneReader } | null = null;

  private constructor(
    private readonly painter: FightPainter,
    private readonly sinks: ReadonlyMap<string, CanvasSink>,
    private readonly cloths: ReadonlyMap<FightCue, Cloths>,
    private readonly inputs: readonly Input[],
  ) {}

  /** Null when this browser cannot read the fights: the video is made without them. */
  static async open(
    cues: readonly FightCue[],
    factions: readonly Faction[],
    width: number,
    signal: AbortSignal,
  ): Promise<FightFilm | null> {
    if (cues.length === 0) return null;
    const painter = FightPainter.create(width);
    if (!painter) return null;
    const inputs: Input[] = [];
    try {
      const urls = [...new Set(cues.map(({ scene }) => fightUrl(scene)))];
      const sinks = await Promise.all(
        urls.map(async (url) => {
          const response = await fetch(url, { signal });
          if (!response.ok) throw new Error(`No ${url}.`);
          const source = new BlobSource(await response.blob());
          const input = new Input({ formats: ALL_FORMATS, source });
          inputs.push(input);
          const track = await input.getPrimaryVideoTrack();
          if (!track || !(await track.canDecode())) throw new Error("No decoder.");
          return [url, new CanvasSink(track, { poolSize: 4 })] as const;
        }),
      );
      const cloths = await Promise.all(
        cues.map(async (cue) => [cue, await clothsFor(cue, factions)] as const),
      );
      return new FightFilm(painter, new Map(sinks), new Map(cloths), inputs);
    } catch {
      signal.throwIfAborted();
      for (const input of inputs) input.dispose();
      painter.dispose();
      return null;
    }
  }

  /** The picture of a fight after so many seconds, to be drawn right away. */
  async pictureAt(cue: FightCue, seconds: number): Promise<HTMLCanvasElement | null> {
    if (this.reader?.cue !== cue) {
      this.reader?.reader.close();
      const { from, to } = FIGHT_SCENES[cue.scene];
      const sink = this.sinks.get(fightUrl(cue.scene));
      const cloths = this.cloths.get(cue);
      if (!sink || !cloths) return null;
      this.reader = { cue, reader: new SceneReader(sink, from, to) };
      this.painter.setFlags(cloths);
    }
    const { at, scale } = fightMoment(cue.scene, seconds);
    const picture = await this.reader.reader.at(at);
    if (!picture) return null;
    this.painter.draw(picture, {
      isMirrored: cue.isMirrored,
      scale,
      seed: Math.round(seconds * 24),
    });
    return this.painter.canvas;
  }

  close(): void {
    this.reader?.reader.close();
    this.reader = null;
    for (const input of this.inputs) input.dispose();
    this.painter.dispose();
  }
}
