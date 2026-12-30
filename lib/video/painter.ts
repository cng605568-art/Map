import type { Map as MapLibreMap } from "maplibre-gl";
import {
  collectSubFlags,
  densityOf,
  flagsPerLine,
  leadGroups,
  roomForRows,
  rowUnits,
  widestKeyframe,
} from "@/components/hud/casualtiesLayout";
import { CloudDrift, cloudOpacity, cloudScale, cloudTileSize } from "@/components/hud/cloudSheet";
import { CLOUD_TILE_SIZE } from "@/components/hud/cloudTexture";
import { SIDE_ON } from "@/components/map/markers/MarkerEditors";
import { counterSizePx, stampSizePx } from "@/components/map/markers/markerMath";
import { createSpacePainter } from "@/components/map/tools/spaceBackdrop";
import { getStageZoomOffset } from "@/components/map/tools/stageFraming";
import { drawUnits, locate } from "@/components/map/units/drawUnits";
import { conquestStage } from "@/lib/conquest/stage";
import { SATELLITE_ATTRIBUTION } from "@/lib/constants";
import { formatCount } from "@/lib/utils";
import type {
  BattleStamp,
  Faction,
  Flag,
  Headline,
  Keyframe,
  LngLat,
  ProjectSettings,
  Scene,
  TroopMarker,
} from "@/types/war";
import { type Artwork, flagKey, STAMP_MARGIN } from "./artwork";
import { FILM_STAGE } from "./format";
import { blastFlash, blastRing, headlineIn, headlineOut, stampPop } from "./motion";

/*
 * Draws one frame of a video: the map, and over it everything that the page shows with HTML.
 * Sizes are those of hud.css, markers.css and map.css on a 1920 x 1080 stage.
 */

const WIDTH = 1920;
const HEIGHT = 1080;
const PER_STAGE_PX = WIDTH / FILM_STAGE.width;

const EDGE = 28;
const DATE_SIZE = 52;
const HEADLINE = { size: 34, bottom: 58, padX: 24, padY: 11, gap: 16, flagW: 54, flagH: 36 };
const PANEL = { left: 20, right: 22, top: 14, bottom: 20, title: 31, titleLine: 37, gap: 10 };

/** Weight, and how much narrower than normal the letters are: a canvas knows no exact width. */
interface Face {
  weight: number;
  squeeze: number;
}
const COUNTER: Face = { weight: 800, squeeze: 0.9536 };
const COUNT: Face = { weight: 800, squeeze: 0.9696 };
const DATE: Face = { weight: 800, squeeze: 0.9856 };
const TITLE: Face = { weight: 700, squeeze: 1 };
const NEWS: Face = { weight: 750, squeeze: 0.9835 };
const CREDIT: Face = { weight: 400, squeeze: 1 };

interface Shadow {
  y: number;
  blur: number;
  color: string;
}

interface Writing {
  align?: CanvasTextAlign;
  outline?: { width: number; color: string };
  shadows?: readonly Shadow[];
  color?: string;
}

/** Shadows are cast by letters that stand this far outside the picture. */
const OFFSTAGE = 6000;

type Canvas2D = CanvasRenderingContext2D;

function createLayer(width: number, height: number): { canvas: HTMLCanvasElement; pen: Canvas2D } {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.ceil(width));
  canvas.height = Math.max(1, Math.ceil(height));
  const pen = canvas.getContext("2d");
  if (!pen) throw new Error("This browser could not set up a picture to draw on.");
  return { canvas, pen };
}

export interface FramePainterOptions {
  canvas: HTMLCanvasElement;
  map: MapLibreMap;
  artwork: Artwork;
  factions: readonly Faction[];
  keyframes: readonly Keyframe[];
  settings: Pick<ProjectSettings, "projection" | "showAtmosphere" | "cinemaCredit">;
}

export class FramePainter {
  private readonly pen: Canvas2D;
  private readonly family = getComputedStyle(document.body).fontFamily;
  /** Pixels of the video for every unit of this file. */
  private readonly unit: number;
  private readonly lens: HTMLCanvasElement | null;
  private readonly space: ReturnType<typeof createSpacePainter> | null;
  private readonly clouds: CloudDrift;
  private readonly cloudPattern: CanvasPattern | null;
  private readonly panel: CasualtiesPainter;
  /** When each stamp first showed up. Those of the first frame have always been there. */
  private readonly arrivals = new Map<string, number>();
  private headline: { now: Headline | null; since: number; before: Headline | null } | null = null;
  private last: number | null = null;

  constructor(private readonly options: FramePainterOptions) {
    const { canvas, map, artwork, settings } = options;
    const pen = canvas.getContext("2d", { alpha: false });
    if (!pen) throw new Error("This browser could not set up a picture to draw on.");
    this.pen = pen;
    this.unit = canvas.width / WIDTH;
    this.lens = settings.showAtmosphere ? paintLens() : null;
    this.space = settings.projection === "globe" ? createSpacePainter() : null;
    this.clouds = new CloudDrift(map);
    this.cloudPattern = pen.createPattern(artwork.clouds, "repeat");
    this.panel = new CasualtiesPainter(options, this.unit, this.write);
  }

  /** Call it right after the map has drawn itself: its picture is gone a moment later. */
  paint(scene: Scene, seconds: number): void {
    const { pen, unit } = this;
    pen.setTransform(unit, 0, 0, unit, 0, 0);
    pen.imageSmoothingQuality = "high";
    this.paintGround();
    if (this.options.settings.showAtmosphere) this.paintSky(seconds);
    this.paintUnits();
    this.paintStamps(scene.stamps, seconds);
    this.paintCounters(scene.troops);
    this.panel.paint(pen, scene);
    this.paintDate(scene.date);
    this.paintHeadline(scene.headline ?? null, seconds);
    if (this.options.settings.cinemaCredit) this.paintCredit();
    this.last = seconds;
  }

  /** Lays a whole picture over the frame. */
  paintOver(picture: CanvasImageSource, opacity: number): void {
    const { pen } = this;
    pen.save();
    pen.globalAlpha = opacity;
    pen.drawImage(picture, 0, 0, WIDTH, HEIGHT);
    pen.restore();
  }

  /* -------------------------- map and sky -------------------------- */

  private paintGround(): void {
    const { pen, space } = this;
    const { map } = this.options;
    if (space) {
      pen.save();
      pen.scale(PER_STAGE_PX, PER_STAGE_PX);
      space(pen, map);
      pen.restore();
    }
    pen.drawImage(map.getCanvas(), 0, 0, WIDTH, HEIGHT);
  }

  private paintSky(seconds: number): void {
    const { pen, clouds, cloudPattern, lens } = this;
    const { map, settings } = this.options;
    const { width, height } = FILM_STAGE;
    clouds.follow();
    clouds.blow(seconds - (this.last ?? seconds));
    const diagonal = Math.hypot(width, height);
    const opacity = cloudOpacity(map, settings.projection, diagonal / 2);
    if (cloudPattern && opacity > 0) {
      const scale = cloudScale(map);
      const texel = cloudTileSize(width, height) / CLOUD_TILE_SIZE;
      const reach = diagonal / 2 / (scale * texel) + 2;
      const wrap = (value: number) =>
        (((value / texel) % CLOUD_TILE_SIZE) + CLOUD_TILE_SIZE) % CLOUD_TILE_SIZE;
      const [x, y] = [wrap(clouds.x), wrap(clouds.y)];
      pen.save();
      pen.globalAlpha = opacity;
      pen.translate(WIDTH / 2, HEIGHT / 2);
      pen.rotate((-map.getBearing() * Math.PI) / 180);
      pen.scale(PER_STAGE_PX * scale * texel, PER_STAGE_PX * scale * texel);
      pen.translate(-x, -y);
      pen.fillStyle = cloudPattern;
      pen.fillRect(x - reach, y - reach, reach * 2, reach * 2);
      pen.restore();
    }
    if (lens) pen.drawImage(lens, 0, 0, WIDTH, HEIGHT);
  }

  /* -------------------------- on the map -------------------------- */

  /** Where a place is in the picture, or null when it is round the back of the globe. */
  private locate(place: LngLat): [x: number, y: number] | null {
    const { map, settings } = this.options;
    const at = locate(map, settings.projection, place);
    return at && [at.x * PER_STAGE_PX, at.y * PER_STAGE_PX];
  }

  private paintUnits(): void {
    const { frame } = conquestStage.getState();
    if (!frame || !("units" in frame)) return;
    const { pen } = this;
    const { map, settings, artwork } = this.options;
    pen.save();
    pen.scale(PER_STAGE_PX, PER_STAGE_PX);
    drawUnits(
      pen,
      map,
      settings.projection,
      frame.units,
      (flag) => artwork.units.get(flagKey(flag)) ?? null,
    );
    pen.restore();
  }

  private paintStamps(stamps: readonly BattleStamp[], seconds: number): void {
    const { pen, arrivals } = this;
    const { map, artwork } = this.options;
    const size = stampSizePx(WIDTH, HEIGHT, map.getZoom() - getStageZoomOffset());
    const shown = new Set(stamps.map((stamp) => stamp.id));
    for (const id of arrivals.keys()) if (!shown.has(id)) arrivals.delete(id);
    for (const stamp of stamps) {
      const known = arrivals.get(stamp.id);
      const arrival = known ?? (this.last === null ? -Infinity : seconds);
      if (known === undefined) arrivals.set(stamp.id, arrival);
      const age = seconds - arrival;
      const at = this.locate(stamp.position);
      const art = artwork.stamps.get(stamp.kind);
      if (!at || !art) continue;
      const pop = stampPop(age);
      const opacity = stamp.opacity ?? 1;
      const px = size * stamp.scale;
      pen.save();
      pen.translate(at[0], at[1]);
      if (stamp.kind === "explosion" && age < 1) this.paintBlast(px, size, age, opacity);
      pen.rotate((stamp.rotation * Math.PI) / 180);
      const isMirrored = SIDE_ON.has(stamp.kind) && Math.abs(stamp.rotation) > 90;
      pen.scale(pop.scale, isMirrored ? -pop.scale : pop.scale);
      pen.globalAlpha = opacity * pop.opacity;
      const wide = px * (1 + STAMP_MARGIN * 2);
      pen.drawImage(art, -wide / 2, -wide / 2, wide, wide);
      pen.restore();
    }
  }

  private paintBlast(px: number, stampSize: number, age: number, opacity: number): void {
    const { pen } = this;
    const flash = blastFlash(age);
    if (flash.opacity > 0) {
      const radius = (px / 2) * flash.scale;
      const light = pen.createRadialGradient(0, 0, 0, 0, 0, radius);
      light.addColorStop(0, "#fffbe8");
      light.addColorStop(0.38, "rgb(255 214 102 / 95%)");
      light.addColorStop(0.62, "rgb(255 122 26 / 62%)");
      light.addColorStop(1, "rgb(255 122 26 / 0%)");
      pen.globalAlpha = opacity * flash.opacity;
      pen.fillStyle = light;
      pen.beginPath();
      pen.arc(0, 0, radius, 0, Math.PI * 2);
      pen.fill();
    }
    const ring = blastRing(age);
    if (ring.opacity > 0) {
      const line = stampSize * 0.045 * ring.scale;
      pen.globalAlpha = opacity * ring.opacity;
      pen.strokeStyle = "#fff3d0";
      pen.lineWidth = line;
      pen.beginPath();
      pen.arc(0, 0, Math.max(0, (px / 2) * ring.scale - line / 2), 0, Math.PI * 2);
      pen.stroke();
    }
  }

  private paintCounters(troops: readonly TroopMarker[]): void {
    const { pen } = this;
    const { map, factions } = this.options;
    const base = counterSizePx(WIDTH, HEIGHT, map.getZoom() - getStageZoomOffset());
    for (const troop of troops) {
      if (troop.factionId !== null && !factions.some(({ id }) => id === troop.factionId)) continue;
      const at = this.locate(troop.position);
      if (!at) continue;
      const size = base * troop.scale;
      pen.save();
      pen.globalAlpha = troop.opacity ?? 1;
      pen.translate(at[0], at[1]);
      pen.rotate((troop.rotation * Math.PI) / 180);
      this.write(pen, formatCount(troop.value), 0, size * 0.342, size, COUNTER, {
        align: "center",
        outline: { width: size * 0.17, color: "#06080b" },
        shadows: [
          { y: 0, blur: size * 0.42, color: "rgb(0 0 0 / 60%)" },
          { y: size * 0.05, blur: size * 0.14, color: "rgb(0 0 0 / 85%)" },
        ],
      });
      pen.restore();
    }
  }

  /* -------------------------- over the map -------------------------- */

  private paintDate(date: string): void {
    const text = date.trim();
    if (!text) return;
    const { pen } = this;
    // What the panel leaves free, for a name in place of a date.
    const room = WIDTH - this.panel.width - EDGE * 2 - 20;
    const wide = this.measure(pen, text, DATE_SIZE, DATE);
    const size = DATE_SIZE * Math.min(1, room / wide);
    this.write(pen, text, WIDTH - EDGE, EDGE + size * this.ascent(pen, DATE), size, DATE, {
      align: "right",
      outline: { width: size * 0.155, color: "#000" },
      shadows: [{ y: 3, blur: 5, color: "rgb(0 0 0 / 80%)" }],
    });
  }

  private paintHeadline(next: Headline | null, seconds: number): void {
    // The one of the first frame is simply there.
    this.headline ??= { now: next, since: -Infinity, before: null };
    if (next?.text !== this.headline.now?.text) {
      this.headline = { now: next, since: seconds, before: this.headline.now };
    }
    const { now, since, before } = this.headline;
    const age = seconds - since;
    if (now) {
      const share = headlineIn(age);
      this.drawHeadline(now, share, (1 - share) * 22);
    } else if (before && age < 0.26) {
      this.drawHeadline(before, headlineOut(age), 0);
    }
  }

  private drawHeadline({ text, flag }: Headline, opacity: number, sink: number): void {
    if (opacity <= 0) return;
    const { pen } = this;
    const { padX, padY, gap, flagW, flagH, bottom } = HEADLINE;
    const beside = flag ? flagW + gap : 0;
    const room = WIDTH - 80 - padX * 2 - 2 - beside;
    const full = this.measure(pen, text, HEADLINE.size, NEWS);
    const size = HEADLINE.size * Math.min(1, room / full);
    const wide = Math.min(full, room);
    const width = wide + beside + padX * 2 + 2;
    const height = Math.max(flag ? flagH : 0, HEADLINE.size * 1.2) + padY * 2 + 2;
    const left = Math.round((WIDTH - width) / 2);
    const top = Math.round(HEIGHT - bottom - height + sink);
    pen.save();
    pen.globalAlpha = opacity;
    drawBox(pen, left, top, width, height, 5, "rgb(2 6 23 / 78%)");
    if (flag) {
      const flagTop = Math.round(top + (height - flagH) / 2);
      this.panel.drawFlag(pen, flag, null, left + 1 + padX, flagTop, flagW, flagH, false);
    }
    const middle = top + height / 2;
    this.write(
      pen,
      text,
      left + 1 + padX + beside,
      middle + (size * (this.ascent(pen, NEWS) - this.descent(pen, NEWS))) / 2,
      size,
      NEWS,
      { shadows: [{ y: 2, blur: 4, color: "rgb(0 0 0 / 90%)" }] },
    );
    pen.restore();
  }

  private paintCredit(): void {
    const size = 15;
    const line = size * 1.4;
    const { pen } = this;
    const baseline =
      HEIGHT - 7.5 - line / 2 + (size * (this.ascent(pen, CREDIT) - this.descent(pen, CREDIT))) / 2;
    this.write(pen, SATELLITE_ATTRIBUTION, WIDTH - 12, baseline, size, CREDIT, {
      align: "right",
      color: "rgb(255 255 255 / 66%)",
      shadows: [
        { y: 0, blur: 5, color: "rgb(0 0 0 / 70%)" },
        { y: 1.5, blur: 3, color: "rgb(0 0 0 / 90%)" },
      ],
    });
  }

  /* -------------------------- letters -------------------------- */

  private readonly metrics = new Map<string, number>();

  private setFace(pen: Canvas2D, size: number, { weight }: Face): void {
    pen.font = `${weight} ${size}px ${this.family}`;
  }

  /** Metrics are taken once, at a size where rounding does not matter. */
  private metric(key: string, take: () => number): number {
    const known = this.metrics.get(key);
    if (known !== undefined) return known;
    const value = take();
    if (this.metrics.size > 400) this.metrics.clear();
    this.metrics.set(key, value);
    return value;
  }

  private ascent(pen: Canvas2D, face: Face): number {
    return this.metric(`ascent ${face.weight}`, () => {
      this.setFace(pen, 200, face);
      return pen.measureText("0").fontBoundingBoxAscent / 200;
    });
  }

  private descent(pen: Canvas2D, face: Face): number {
    return this.metric(`descent ${face.weight}`, () => {
      this.setFace(pen, 200, face);
      return pen.measureText("0").fontBoundingBoxDescent / 200;
    });
  }

  private measure(pen: Canvas2D, text: string, size: number, face: Face): number {
    const wide = this.metric(`${face.weight} ${text}`, () => {
      this.setFace(pen, 200, face);
      return pen.measureText(text).width / 200;
    });
    return wide * size * face.squeeze;
  }

  private readonly write: Write = Object.assign(
    (
      pen: Canvas2D,
      text: string,
      x: number,
      y: number,
      size: number,
      face: Face,
      { align = "left", outline, shadows = [], color = "#fff" }: Writing = {},
    ) => {
      pen.save();
      pen.translate(x, y);
      pen.scale(face.squeeze, 1);
      this.setFace(pen, size, face);
      pen.textAlign = align;
      pen.textBaseline = "alphabetic";
      pen.lineJoin = "round";
      // Shadows ignore the turn and the scale of what casts them, so both are undone by hand.
      const { a, b, c, d } = pen.getTransform();
      const unit = Math.hypot(c, d);
      if (shadows.length > 0) {
        pen.save();
        pen.fillStyle = "#000";
        for (const shadow of shadows) {
          pen.shadowColor = shadow.color;
          pen.shadowBlur = shadow.blur * unit;
          // Letters far to the left, whose shadow lands where they would have been.
          pen.shadowOffsetX = OFFSTAGE * a + shadow.y * c;
          pen.shadowOffsetY = OFFSTAGE * b + shadow.y * d;
          pen.fillText(text, -OFFSTAGE, 0);
        }
        pen.restore();
      }
      if (outline) {
        pen.strokeStyle = outline.color;
        pen.lineWidth = outline.width;
        pen.strokeText(text, 0, 0);
      }
      pen.fillStyle = color;
      pen.fillText(text, 0, 0);
      pen.restore();
    },
    {
      measure: (pen: Canvas2D, text: string, size: number, face: Face) =>
        this.measure(pen, text, size, face),
      ascent: (pen: Canvas2D, face: Face) => this.ascent(pen, face),
      descent: (pen: Canvas2D, face: Face) => this.descent(pen, face),
    },
  );
}

interface Write {
  (
    pen: Canvas2D,
    text: string,
    x: number,
    y: number,
    size: number,
    face: Face,
    writing?: Writing,
  ): void;
  measure(pen: Canvas2D, text: string, size: number, face: Face): number;
  ascent(pen: Canvas2D, face: Face): number;
  descent(pen: Canvas2D, face: Face): number;
}

function drawBox(
  pen: Canvas2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
  fill: string,
): void {
  pen.beginPath();
  pen.roundRect(x, y, width, height, radius);
  pen.fillStyle = fill;
  pen.fill();
  pen.beginPath();
  pen.roundRect(x + 0.5, y + 0.5, width - 1, height - 1, radius - 0.5);
  pen.strokeStyle = "rgb(255 255 255 / 25%)";
  pen.lineWidth = 1;
  pen.stroke();
}

/** Haze from above and a dark rim, as `.atmosphere-lens` has them. Never changes. */
function paintLens(): HTMLCanvasElement {
  // Nothing in it is sharp, so half the size will do.
  const [width, height] = [WIDTH / 2, HEIGHT / 2];
  const { canvas, pen } = createLayer(width, height);
  const ellipse = (
    x: number,
    y: number,
    radiusX: number,
    radiusY: number,
    stops: readonly [at: number, color: string][],
  ) => {
    const end = Math.max(1, ...stops.map(([at]) => at));
    pen.save();
    pen.translate(x * width, y * height);
    pen.scale(radiusX * width * end, radiusY * height * end);
    const gradient = pen.createRadialGradient(0, 0, 0, 0, 0, 1);
    for (const [at, color] of stops) gradient.addColorStop(at / end, color);
    pen.fillStyle = gradient;
    pen.fillRect(-20, -20, 40, 40);
    pen.restore();
  };
  // A circle that reaches the corners.
  const corner = Math.hypot(width, height) / 2;
  ellipse(0.5, 0.5, corner / width, corner / height, [
    [0.62, "rgb(3 8 20 / 0%)"],
    [1, "rgb(3 8 20 / 30%)"],
  ]);
  ellipse(0.5, 0.5, 0.78, 0.82, [
    [0.58, "rgb(5 11 26 / 0%)"],
    [0.74, "rgb(5 11 26 / 12%)"],
    [0.9, "rgb(4 9 22 / 34%)"],
    [1.08, "rgb(3 7 18 / 56%)"],
    [1.25, "rgb(2 5 14 / 70%)"],
  ]);
  ellipse(0.5, -0.04, 0.85, 0.3, [
    [0, "rgb(184 212 242 / 26%)"],
    [0.4, "rgb(174 205 240 / 14%)"],
    [0.72, "rgb(162 198 238 / 5%)"],
    [1, "rgb(162 198 238 / 0%)"],
  ]);
  return canvas;
}

interface CountSpot {
  id: string;
  x: number;
  baseline: number;
  size: number;
}

/** The casualties panel. All of it but the numbers is drawn once and kept until flags change. */
class CasualtiesPainter {
  width = 0;
  private readonly groups;
  private readonly reserve: string;
  private kept: { allies: Scene["allies"]; canvas: HTMLCanvasElement; spots: CountSpot[] } | null =
    null;
  private readonly glass = createLayer(48, 48);

  constructor(
    private readonly options: FramePainterOptions,
    private readonly unit: number,
    private readonly write: Write,
  ) {
    this.groups = leadGroups(options.factions);
    this.reserve = formatCount(Number("8".repeat(widestKeyframe(options.keyframes))));
  }

  paint(pen: Canvas2D, scene: Scene): void {
    if (this.groups.length === 0) return;
    if (this.kept?.allies !== scene.allies) this.kept = this.compose(scene.allies);
    const { canvas, spots } = this.kept;
    const [width, height] = [canvas.width / this.unit, canvas.height / this.unit];
    this.frost(pen, this.width, height);
    pen.drawImage(canvas, EDGE, EDGE, width, height);
    for (const { id, x, baseline, size } of spots) {
      const text = formatCount(scene.casualties[id] ?? 0);
      this.write(pen, text, EDGE + x, EDGE + baseline, size, COUNT, {
        shadows: [
          { y: 0, blur: 14, color: "rgb(0 0 0 / 45%)" },
          { y: 0, blur: 2, color: "rgb(0 0 0 / 90%)" },
          { y: 2, blur: 4, color: "rgb(0 0 0 / 95%)" },
        ],
      });
    }
  }

  /** Frosted glass: the map under the panel, shrunk to a few pixels and stretched again. */
  private frost(pen: Canvas2D, width: number, height: number): void {
    const { canvas: small, pen: glass } = this.glass;
    const { canvas } = this.options;
    const { unit } = this;
    glass.imageSmoothingQuality = "high";
    glass.drawImage(
      canvas,
      EDGE * unit,
      EDGE * unit,
      width * unit,
      height * unit,
      0,
      0,
      small.width,
      small.height,
    );
    pen.save();
    pen.beginPath();
    pen.roundRect(EDGE, EDGE, width, height, 5);
    pen.clip();
    pen.drawImage(small, EDGE, EDGE, width, height);
    pen.restore();
  }

  private compose(allies: Scene["allies"]) {
    const { groups, write, unit } = this;
    const measuring = createLayer(1, 1).pen;
    const k = densityOf(roomForRows(HEIGHT), rowUnits(groups, allies));
    const px = (units: number) => Math.round(units * k);
    const keyWidth = Math.max(4, px(8));
    const size = 40 * k;
    const countX = PANEL.left + 1 + keyWidth + px(69) + px(16);
    const inner = Math.max(
      countX - PANEL.left - 1 + write.measure(measuring, this.reserve, size, COUNT),
      write.measure(measuring, "Casualties:", PANEL.title, TITLE),
    );
    this.width = Math.min(WIDTH - EDGE * 2, Math.ceil(inner + PANEL.left + PANEL.right + 2));
    const content = this.width - PANEL.left - PANEL.right - 2;

    let y = 1 + PANEL.top + PANEL.titleLine + PANEL.gap;
    const spots: CountSpot[] = [];
    const flags: (() => void)[] = [];
    let pen: Canvas2D | null = null;
    const put = (
      flag: Flag,
      fallback: string | null,
      box: [x: number, y: number, width: number, height: number],
    ) => flags.push(() => pen && this.drawFlag(pen, flag, fallback, ...box, true));

    const left = PANEL.left + 1;
    groups.forEach(({ lead, vassals }, i) => {
      if (i > 0) y += px(17);
      const height = px(46);
      const top = y;
      flags.push(() => {
        if (!pen) return;
        // One frame around the key and the flag together.
        pen.fillStyle = "rgb(0 0 0 / 75%)";
        pen.shadowColor = "rgb(0 0 0 / 55%)";
        pen.shadowBlur = 9 * unit;
        pen.shadowOffsetY = 3 * unit;
        pen.fillRect(left - 1, top - 1, keyWidth + px(69) + 2, height + 2);
        pen.shadowColor = "transparent";
        pen.fillStyle = lead.border;
        pen.fillRect(left, top, keyWidth, height);
        pen.fillStyle = lead.fill;
        pen.fillRect(left + 1, top + 1, keyWidth - 2, height - 2);
      });
      put(lead.flag, lead.fill, [left + keyWidth, top, px(69), height]);
      const lift = write.ascent(measuring, COUNT) - write.descent(measuring, COUNT);
      const baseline = top + height / 2 + (size * lift) / 2;
      spots.push({ id: lead.id, x: countX, baseline, size });
      y += height;

      const extra = collectSubFlags(allies[lead.id] ?? [], vassals);
      if (extra.length === 0) return;
      const perLine = flagsPerLine(extra.length);
      const gap = px(6);
      const wide = Math.min(px(34), (content - gap * (perLine - 1)) / perLine);
      const high = Math.min(px(23), (wide * 23) / 34);
      y += px(8);
      extra.forEach(({ flag, fallbackColor }, n) => {
        const line = Math.floor(n / perLine);
        put(flag, fallbackColor ?? null, [
          left + (n % perLine) * (wide + gap),
          y + line * (px(23) + gap) + (px(23) - high) / 2,
          wide,
          high,
        ]);
      });
      y += Math.ceil(extra.length / perLine) * (px(23) + gap) - gap;
    });

    const height = y + PANEL.bottom + 1;
    const layer = createLayer(this.width * unit, height * unit);
    pen = layer.pen;
    pen.scale(unit, unit);
    pen.imageSmoothingQuality = "high";
    drawBox(pen, 0, 0, this.width, height, 5, "rgb(2 6 23 / 70%)");
    const lift = write.ascent(pen, TITLE) - write.descent(pen, TITLE);
    const baseline = 1 + PANEL.top + PANEL.titleLine / 2 + (PANEL.title * lift) / 2;
    write(pen, "Casualties:", left, baseline, PANEL.title, TITLE, {
      shadows: [{ y: 2, blur: 4, color: "rgb(0 0 0 / 95%)" }],
    });
    for (const draw of flags) draw();
    return { allies, canvas: layer.canvas, spots };
  }

  /** Fills the box as `object-fit: cover` does, with a thin frame to set it off. */
  drawFlag(
    pen: Canvas2D,
    flag: Flag,
    fallback: string | null,
    x: number,
    y: number,
    width: number,
    height: number,
    hasRim: boolean,
  ): void {
    const image = this.options.artwork.flags.get(flagKey(flag));
    pen.fillStyle = "rgb(0 0 0 / 70%)";
    pen.fillRect(x - 1, y - 1, width + 2, height + 2);
    if (image) {
      const scale = Math.max(width / image.width, height / image.height);
      const [w, h] = [width / scale, height / scale];
      pen.drawImage(
        image,
        (image.width - w) / 2,
        (image.height - h) / 2,
        w,
        h,
        x,
        y,
        width,
        height,
      );
    } else {
      pen.fillStyle = fallback ?? "#3a4350";
      pen.fillRect(x, y, width, height);
    }
    if (!hasRim) return;
    pen.strokeStyle = "rgb(255 255 255 / 34%)";
    pen.lineWidth = 1;
    pen.strokeRect(x + 0.5, y + 0.5, width - 1, height - 1);
  }
}
