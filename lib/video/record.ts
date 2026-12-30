import { type Map as MapLibreMap, setNow } from "maplibre-gl";
import { poseToMapCamera, readPose } from "@/components/map/tools/stageFraming";
import type { FightCue } from "@/lib/battle/types";
import { conquestStage } from "@/lib/conquest/stage";
import { divePose } from "@/lib/fights/camera";
import { FightFilm } from "@/lib/fights/film";
import { fightMoment } from "@/lib/fights/scenes";
import { playback } from "@/lib/playbackEngine";
import { useWarStore } from "@/store/warStore";
import type { CameraPose } from "@/types/war";
import { loadArtwork } from "./artwork";
import { VideoWriter } from "./encoder";
import { FILM_STAGE, VideoError, type VideoPlan } from "./format";
import { FramePainter } from "./painter";
import { showPreview } from "./preview";
import { Schedule } from "./schedule";
import { Soundtrack } from "./soundtrack";

/** Longest wait for imagery, for the first frame and for any later one. */
const FIRST_TILES_MS = 12_000;
const TILES_MS = 5000;
const TILE_POLL_MS = 8;
/** Tiles fade in; those of the first frame should have done so before it. */
const RUN_UP_MS = 2000;
const REPORT_EVERY_MS = 120;
const POSTER_WIDTH = 640;
/** How far into the war the still picture is taken: by then there is something to see. */
const POSTER_AT = 0.45;

export interface Recording {
  blob: Blob;
  /** A still of the war, as a data URL. */
  poster: string;
  seconds: number;
}

export interface Progress {
  /** 0..1 */
  share: number;
  /** Null until there is something to go by. */
  secondsLeft: number | null;
}

/** Lets the page breathe. Not slowed down in a tab that is out of sight, unlike a timer. */
function nextTask(): Promise<void> {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(null);
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Draws the map, and once more when the tiles that were missing are there. */
async function settle(map: MapLibreMap, limitMs: number, signal: AbortSignal): Promise<void> {
  const until = performance.now() + limitMs;
  for (;;) {
    map.redraw();
    if (map.areTilesLoaded() || performance.now() > until) return;
    while (!map.areTilesLoaded() && performance.now() <= until) {
      await sleep(TILE_POLL_MS);
      signal.throwIfAborted();
    }
  }
}

function takePoster(frame: HTMLCanvasElement): string {
  const canvas = document.createElement("canvas");
  canvas.width = POSTER_WIDTH;
  canvas.height = (POSTER_WIDTH * FILM_STAGE.height) / FILM_STAGE.width;
  canvas.getContext("2d")?.drawImage(frame, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.8);
}

/**
 * Makes a video of the war on stage, one frame after the other. Nothing depends on how long
 * a frame takes: a slow phone only needs more time for the same video.
 *
 * The map has to be on a borrowed stage (see `borrowStage`), which also starts its clock again.
 */
export async function recordWar(
  map: MapLibreMap,
  plan: VideoPlan,
  /** What the war is interrupted for, and whether that can be heard. */
  fights: { cues: readonly FightCue[]; hasSound: boolean },
  signal: AbortSignal,
  onProgress: (progress: Progress) => void,
): Promise<Recording> {
  if (!conquestStage.getState().isReady) {
    throw new VideoError("The graphics of this device cannot draw the war for a video.");
  }
  const { factions, keyframes, settings } = useWarStore.getState();
  const { frame: opening } = conquestStage.getState();
  const armies = opening && "units" in opening ? opening.film.flags : [];
  const [artwork, film] = await Promise.all([
    loadArtwork(factions, keyframes, armies),
    FightFilm.open(fights.cues, factions, plan.width, signal),
    document.fonts.load("800 40px Archivo").catch(() => undefined),
  ]);
  signal.throwIfAborted();
  const schedule = new Schedule(keyframes, plan.fps, film ? fights.cues : []);
  const soundtrack = fights.hasSound
    ? await Soundtrack.create(schedule.stops, schedule.seconds, signal)
    : null;

  const canvas = document.createElement("canvas");
  canvas.width = plan.width;
  canvas.height = plan.height;
  const painter = new FramePainter({ canvas, map, artwork, factions, keyframes, settings });
  const writer = await VideoWriter.open(canvas, plan, schedule.frames, soundtrack);

  let isLost = false;
  const onLost = () => {
    isLost = true;
  };
  map.on("webglcontextlost", onLost);
  const epoch = performance.now();
  try {
    signal.throwIfAborted();
    // From here on the map lives by the clock of the video.
    setNow(epoch - RUN_UP_MS);
    playback.showFrame(schedule.positionAt(0));
    await settle(map, FIRST_TILES_MS, signal);

    const started = performance.now();
    let reported = 0;
    let poster = "";
    const posterFrame = Math.round(schedule.frames * POSTER_AT);
    /** Where the map was when it was interrupted. */
    let pose: CameraPose | null = null;
    for (let frame = 0; frame < schedule.frames; frame += 1) {
      const seconds = schedule.secondsAt(frame);
      const { position, fight } = schedule.momentAt(frame);
      const moment = fight && fightMoment(fight.cue.scene, fight.seconds);
      setNow(epoch + seconds * 1000);
      if (pose && !fight) {
        map.jumpTo(poseToMapCamera(pose));
        pose = null;
      }
      // Nothing of the map is in sight while a fight fills the picture.
      if (!moment || moment.cover < 1) {
        playback.showFrame(position);
        if (fight && moment) {
          pose ??= readPose(map);
          map.jumpTo(poseToMapCamera(divePose(pose, fight.cue, moment)));
        }
        await settle(map, TILES_MS, signal);
      }
      if (isLost) {
        throw new VideoError(
          "The graphics card gave up. Close other tabs or apps, or choose 720p.",
        );
      }
      if (!moment || moment.cover < 1) painter.paint(useWarStore.getState().scene, seconds);
      if (fight && moment && moment.cover > 0) {
        const picture = await film?.pictureAt(fight.cue, fight.seconds);
        if (picture) painter.paintOver(picture, moment.cover);
      }
      if (frame === posterFrame) poster = takePoster(canvas);
      const written = writer.add(frame);

      const now = performance.now();
      if (now - reported > REPORT_EVERY_MS) {
        reported = now;
        showPreview(canvas);
        const share = (frame + 1) / schedule.frames;
        const spent = (now - started) / 1000;
        onProgress({ share, secondsLeft: spent > 2 ? (spent / share) * (1 - share) : null });
      }
      await written;
      await nextTask();
      signal.throwIfAborted();
    }
    onProgress({ share: 1, secondsLeft: 0 });
    const blob = await writer.finish();
    signal.throwIfAborted();
    return { blob, poster, seconds: schedule.seconds };
  } catch (error) {
    writer.cancel();
    throw error;
  } finally {
    map.off("webglcontextlost", onLost);
    film?.close();
  }
}
