import { describe, expect, it } from "vitest";
import type { FightCue } from "@/lib/battle/types";
import { EMPTY_SCENE } from "@/lib/constants";
import { soundCurve, soundSpan } from "@/lib/fights/mix";
import {
  FIGHT_SCENES,
  fightMoment,
  fightSeconds,
  type FightSceneId,
  fightSoundUrl,
  fightUrl,
} from "@/lib/fights/scenes";
import { Schedule } from "@/lib/video/schedule";
import type { Keyframe } from "@/types/war";

const SCENES = Object.keys(FIGHT_SCENES) as FightSceneId[];

describe("the sound of a fight", () => {
  it("lies next to its video", () => {
    for (const id of SCENES) {
      expect(fightSoundUrl(id)).toBe(fightUrl(id).replace(/\.mp4$/, ".mp3"));
    }
  });

  it("is at the same place in its file as the picture, all the way", () => {
    for (const id of SCENES) {
      const { after, offset, length } = soundSpan(id);
      for (let s = 0; s < length; s += 0.1) {
        expect(fightMoment(id, after + s).at).toBeCloseTo(offset + s, 1);
      }
      expect(after + length).toBeLessThan(fightSeconds(id));
      expect(offset + length).toBeCloseTo(FIGHT_SCENES[id].to, 9);
    }
  });

  it("comes in quickly, is full in between and dies away before it ends", () => {
    for (const id of SCENES) {
      const { length } = soundSpan(id);
      const curve = soundCurve(id);
      const at = (seconds: number) => curve[Math.round((seconds / length) * (curve.length - 1))]!;
      expect(at(0)).toBe(0);
      expect(at(0.45)).toBe(1);
      expect(at(length / 2)).toBe(1);
      expect(at(length - 0.6)).toBe(1);
      expect(at(length - 0.25)).toBeCloseTo(0.5, 1);
      expect(at(length)).toBeCloseTo(0, 6);
      // No step that could be heard as a click.
      for (let i = 1; i < curve.length; i += 1) {
        expect(Math.abs(curve[i]! - curve[i - 1]!)).toBeLessThan(0.05);
      }
    }
  });
});

describe("the sound of a video", () => {
  const keyframe = (id: string, transitionMs: number): Keyframe => ({
    id,
    scene: EMPTY_SCENE,
    camera: { center: [0, 0], zoom: 4, bearing: 0, pitch: 0 },
    transitionMs,
  });
  const keyframes = [keyframe("a", 2000), keyframe("b", 3000), keyframe("c", 9999)];
  const cues = [
    { position: 0.5, scene: "assault" },
    { position: 1.5, scene: "duel" },
  ] as unknown as FightCue[];

  it("has each fight where its pictures are", () => {
    const schedule = new Schedule(keyframes, 30, cues);
    expect(schedule.stops.map(({ cue }) => cue)).toEqual(cues);
    for (const { cue, from } of schedule.stops) {
      const { after, offset } = soundSpan(cue.scene);
      for (const s of [0.1, 2, 5]) {
        const { fight } = schedule.momentAt(Math.round((from + after + s) * 30));
        expect(fight?.cue).toBe(cue);
        expect(fightMoment(cue.scene, fight!.seconds).at).toBeCloseTo(offset + s, 1);
      }
    }
  });

  it("never has two fights at once, and is silent without any", () => {
    const { stops, seconds } = new Schedule(keyframes, 60, cues);
    expect(stops[0]!.to).toBeLessThan(stops[1]!.from);
    expect(stops[1]!.to).toBeLessThan(seconds);
    expect(new Schedule(keyframes, 60).stops).toEqual([]);
  });
});
