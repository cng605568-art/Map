import { describe, expect, it } from "vitest";
import { densityOf, flagsPerLine, roomForRows, rowUnits } from "@/components/hud/casualtiesLayout";
import { DEFAULT_FACTIONS, EMPTY_SCENE } from "@/lib/constants";
import {
  FILM_STAGE,
  formatFileSize,
  formatTimeLeft,
  videoFileName,
  videoPlans,
} from "@/lib/video/format";
import { blastRing, cubicBezier, headlineIn, headlineOut, stampPop } from "@/lib/video/motion";
import { Schedule } from "@/lib/video/schedule";
import type { Keyframe } from "@/types/war";

const keyframe = (id: string, transitionMs: number): Keyframe => ({
  id,
  scene: EMPTY_SCENE,
  camera: { center: [0, 0], zoom: 4, bearing: 0, pitch: 0 },
  transitionMs,
});

describe("video formats", () => {
  it("are 16:9, all of them", () => {
    for (const quality of ["1080p", "720p"] as const) {
      for (const { width, height } of videoPlans({ quality, fps: 60 })) {
        expect(width * 9).toBe(height * 16);
      }
    }
    expect(FILM_STAGE.width * 9).toBe(FILM_STAGE.height * 16);
  });

  it("start with H.264 at the size that was asked for", () => {
    const [first] = videoPlans({ quality: "1080p", fps: 60 });
    expect(first).toMatchObject({ width: 1920, height: 1080, codec: "avc", fps: 60 });
    // Level 4.2 is what 1080p at 60 frames a second takes.
    expect(first?.codecString).toBe("avc1.64002a");
    expect(videoPlans({ quality: "720p", fps: 30 })[0]).toMatchObject({ width: 1280, height: 720 });
  });

  it("have an H.264 size for encoders that only take multiples of 16", () => {
    const plain = videoPlans({ quality: "1080p", fps: 30 }).find(
      ({ codec, width, height }) => codec === "avc" && width % 16 === 0 && height % 16 === 0,
    );
    expect(plain).toMatchObject({ width: 1792, height: 1008 });
  });

  it("fall back on other formats only after every H.264 one", () => {
    const codecs = videoPlans({ quality: "1080p", fps: 30 }).map(({ codec }) => codec);
    expect(codecs.lastIndexOf("avc")).toBeLessThan(codecs.indexOf("vp9"));
  });
});

describe("what people read about a video", () => {
  it("is a file name that every system takes", () => {
    expect(videoFileName("Germany vs France")).toBe("Germany vs France.mp4");
    expect(videoFileName('A/B: "C" <D>|?*')).toBe("A B C D.mp4");
    expect(videoFileName("...")).toBe("Battle.mp4");
    expect(videoFileName("Côte d'Ivoire vs Türkiye")).toBe("Côte d'Ivoire vs Türkiye.mp4");
    expect(videoFileName("x".repeat(300)).length).toBeLessThan(90);
  });

  it("is as exact as it can be", () => {
    expect(formatFileSize(4_250_000)).toBe("4.3 MB");
    expect(formatFileSize(51_700_000)).toBe("52 MB");
    expect(formatTimeLeft(4)).toBe("a few seconds");
    expect(formatTimeLeft(41)).toBe("about 45 s");
    expect(formatTimeLeft(200)).toBe("about 3 min");
  });
});

describe("the schedule of a video", () => {
  const keyframes = [keyframe("a", 2000), keyframe("b", 3000), keyframe("c", 9999)];

  it("rests on the opening and on the result, and never goes back", () => {
    const schedule = new Schedule(keyframes, 60);
    const positions = Array.from({ length: schedule.frames }, (_, i) => schedule.positionAt(i));
    expect(positions[0]).toBe(0);
    expect(positions[60]).toBe(0);
    expect(positions.at(-1)).toBe(2);
    expect(positions.at(-120)).toBe(2);
    positions.reduce((before, now) => {
      expect(now).toBeGreaterThanOrEqual(before);
      return now;
    }, 0);
  });

  it("takes the same time at any frame rate", () => {
    const [slow, fast] = [new Schedule(keyframes, 30), new Schedule(keyframes, 60)];
    expect(slow.seconds).toBeCloseTo(fast.seconds, 1);
    expect(fast.frames).toBe(slow.frames * 2);
    expect(slow.positionAt(75)).toBeCloseTo(fast.positionAt(150), 9);
  });
});

describe("entrances in a video", () => {
  it("ease like CSS does", () => {
    const ease = cubicBezier(0.25, 0.1, 0.25, 1);
    expect(ease(0)).toBe(0);
    expect(ease(1)).toBe(1);
    // What browsers make of `ease` halfway through.
    expect(ease(0.5)).toBeCloseTo(0.8024, 3);
  });

  it("let stamps pop in once and then stand still", () => {
    expect(stampPop(0)).toEqual({ opacity: 0, scale: 0.35 });
    expect(stampPop(0.165).scale).toBeCloseTo(1.14, 2);
    expect(stampPop(0.3)).toMatchObject({ opacity: 1, scale: 1 });
    expect(stampPop(Infinity)).toMatchObject({ opacity: 1, scale: 1 });
    expect(blastRing(2).opacity).toBe(0);
  });

  it("bring headlines in and take them away", () => {
    expect([headlineIn(0), headlineIn(0.42), headlineIn(Infinity)]).toEqual([0, 1, 1]);
    expect([headlineOut(0), headlineOut(0.26)]).toEqual([1, 0]);
  });
});

describe("the casualties panel", () => {
  it("shrinks its rows only once they no longer fit", () => {
    const rows = DEFAULT_FACTIONS.map((lead) => ({ lead, vassals: [] }));
    const room = roomForRows(1080);
    expect(densityOf(room, rowUnits(rows, {}))).toBe(1);
    const flags = Array.from({ length: 90 }, (_, i) => ({
      id: `${i}`,
      label: "",
      code: null,
      src: null,
    }));
    const allies = Object.fromEntries(rows.map(({ lead }) => [lead.id, flags]));
    expect(densityOf(room, rowUnits(rows, allies))).toBeLessThan(1);
    expect(flagsPerLine(10)).toBe(5);
  });
});
