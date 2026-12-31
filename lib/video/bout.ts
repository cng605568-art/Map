import { boutSchedule, ROUND_NAMES } from "@/lib/fights/bout";
import { FightFilm } from "@/lib/fights/film";
import { fightMoment } from "@/lib/fights/scenes";
import { type Bout, CORNERS } from "@/store/fightStore";
import { VideoWriter } from "./encoder";
import { loadFlag } from "./flagImages";
import { VideoError, type VideoPlan } from "./format";
import { nextTask, REPORT_EVERY_MS, takePoster } from "./frames";
import { showPreview } from "./preview";
import type { Progress, Recording } from "./record";
import { Soundtrack } from "./soundtrack";

/*
 * The video of a bout: a title card, the fights, and who won. No map, so it is quick to make.
 * Large, and of no use before the first video, so only ever import this with `import()`.
 */

/** How far into the first fight the still picture is taken. */
const POSTER_SECONDS = 2.5;

interface Card {
  heading: string;
  /** Both of them for a fight to come, one for the winner. */
  corners: readonly (0 | 1)[];
  footer: string;
}

function cards({ cues, fighters, winner }: Bout): Card[] {
  const rounds = cues.map(({ scene }, i): Card => {
    const name = ROUND_NAMES[scene];
    const heading = cues.length > 1 ? `Round ${i + 1}: ${name}` : name;
    return { heading, corners: [0, 1], footer: "" };
  });
  return [...rounds, { heading: "Winner", corners: [winner], footer: fighters[winner].name }];
}

/** Writes on one line, smaller if it would not fit. */
function write(
  pen: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  size: number,
  widest: number,
): void {
  pen.font = `800 ${size}px Archivo, sans-serif`;
  const { width } = pen.measureText(text);
  if (width > widest) pen.font = `800 ${(size * widest) / width}px Archivo, sans-serif`;
  pen.fillText(text, x, y);
}

/** A flag cut to 3:2, like the ones on the page. */
function drawFlag(
  pen: CanvasRenderingContext2D,
  image: HTMLImageElement | null,
  color: string,
  x: number,
  y: number,
  width: number,
): void {
  const height = (width * 2) / 3;
  const left = x - width / 2;
  const top = y - height / 2;
  pen.fillStyle = color;
  pen.fillRect(left, top, width, height);
  if (image) {
    const scale = Math.max(width / image.naturalWidth, height / image.naturalHeight);
    const [w, h] = [width / scale, height / scale];
    const [sx, sy] = [(image.naturalWidth - w) / 2, (image.naturalHeight - h) / 2];
    pen.drawImage(image, sx, sy, w, h, left, top, width, height);
  }
  pen.lineWidth = Math.max(2, width / 180);
  pen.strokeStyle = "rgb(255 255 255 / 45%)";
  pen.strokeRect(left, top, width, height);
}

function paintCard(
  { width, height }: VideoPlan,
  backdrop: HTMLCanvasElement,
  card: Card,
  bout: Bout,
  flags: readonly (HTMLImageElement | null)[],
): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const pen = canvas.getContext("2d");
  if (!pen) return canvas;
  pen.imageSmoothingQuality = "high";
  pen.drawImage(backdrop, 0, 0, width, height);
  pen.fillStyle = "#fff";
  pen.textAlign = "center";
  pen.textBaseline = "middle";
  pen.shadowColor = "rgb(0 0 0 / 70%)";
  pen.shadowBlur = height / 60;
  write(pen, card.heading.toUpperCase(), width / 2, height * 0.16, height * 0.075, width * 0.9);

  const [first, second] = card.corners;
  if (second === undefined) {
    const corner = first ?? 0;
    drawFlag(pen, flags[corner] ?? null, CORNERS[corner].fill, width / 2, height * 0.49, width * 0.3);
    pen.fillStyle = "#fff";
    write(pen, card.footer, width / 2, height * 0.82, height * 0.1, width * 0.9);
    return canvas;
  }
  for (const corner of card.corners) {
    const x = width * (corner === 0 ? 0.26 : 0.74);
    drawFlag(pen, flags[corner] ?? null, CORNERS[corner].fill, x, height * 0.48, width * 0.24);
    pen.fillStyle = "#fff";
    write(pen, bout.fighters[corner].name, x, height * 0.72, height * 0.065, width * 0.42);
  }
  write(pen, "VS", width / 2, height * 0.48, height * 0.11, width * 0.2);
  return canvas;
}

/** The first picture of the first fight, darkened, to stand behind the cards. */
function darken({ width, height }: VideoPlan, picture: HTMLCanvasElement | null): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const pen = canvas.getContext("2d");
  if (!pen) return canvas;
  if (picture) pen.drawImage(picture, 0, 0, width, height);
  pen.fillStyle = "rgb(4 7 13 / 74%)";
  pen.fillRect(0, 0, width, height);
  return canvas;
}

export async function recordBout(
  bout: Bout,
  plan: VideoPlan,
  hasSound: boolean,
  signal: AbortSignal,
  onProgress: (progress: Progress) => void,
): Promise<Recording> {
  const { cues, fighters } = bout;
  const { stops, seconds } = boutSchedule(cues);
  const [film, flags] = await Promise.all([
    FightFilm.open(cues, CORNERS, plan.width, signal),
    Promise.all(fighters.map(({ flag }) => loadFlag(flag, 320))),
    document.fonts.load("800 40px Archivo").catch(() => undefined),
  ]);
  if (!film) throw new VideoError("This browser cannot read the fights. Try Chrome or Edge.");
  try {
    const soundtrack = hasSound ? await Soundtrack.create(stops, seconds, signal) : null;
    signal.throwIfAborted();
    const first = stops[0];
    const backdrop = darken(plan, first ? await film.pictureAt(first.cue, 0) : null);
    const painted = cards(bout).map((card) => paintCard(plan, backdrop, card, bout, flags));

    const canvas = document.createElement("canvas");
    canvas.width = plan.width;
    canvas.height = plan.height;
    const pen = canvas.getContext("2d");
    if (!pen) throw new VideoError("This device cannot draw the video.");
    const frames = Math.round(seconds * plan.fps);
    const writer = await VideoWriter.open(canvas, plan, frames, soundtrack);
    try {
      const started = performance.now();
      let reported = 0;
      let poster = "";
      const posterFrame = Math.round(((first?.from ?? 0) + POSTER_SECONDS) * plan.fps);
      for (let frame = 0; frame < frames; frame += 1) {
        const time = frame / plan.fps;
        const index = stops.findIndex(({ to }) => time < to);
        const stop = stops[index];
        const moment = stop && time >= stop.from ? fightMoment(stop.cue.scene, time - stop.from) : null;
        // Behind a fight that fades out is already the card of what comes next.
        let card = index === -1 ? painted.length - 1 : index;
        if (stop && moment && time - stop.from > (stop.to - stop.from) / 2) card += 1;
        pen.globalAlpha = 1;
        if (!moment || moment.cover < 1) pen.drawImage(painted[card]!, 0, 0);
        if (stop && moment && moment.cover > 0) {
          const picture = await film.pictureAt(stop.cue, time - stop.from);
          if (picture) {
            pen.globalAlpha = moment.cover;
            pen.drawImage(picture, 0, 0, plan.width, plan.height);
          }
        }
        if (frame === posterFrame) poster = takePoster(canvas);
        const written = writer.add(frame);

        const now = performance.now();
        if (now - reported > REPORT_EVERY_MS) {
          reported = now;
          showPreview(canvas);
          const share = (frame + 1) / frames;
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
      return { blob, poster, seconds };
    } catch (error) {
      writer.cancel();
      throw error;
    }
  } finally {
    film.close();
  }
}
