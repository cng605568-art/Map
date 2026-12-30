import { readFileSync } from "node:fs";
import type { Map as MapLibreMap } from "maplibre-gl";
import { describe, expect, it, vi } from "vitest";
import { Atlas } from "@/lib/battle/atlas";
import { runBattle } from "@/lib/battle/director";
import type { CountryStats } from "@/lib/battle/roster";
import type { BattleResult, FightCue } from "@/lib/battle/types";
import { EMPTY_SCENE } from "@/lib/constants";
import { divePose } from "@/lib/fights/camera";
import {
  FIGHT_SCENES,
  fightMoment,
  fightSeconds,
  type FightSceneId,
} from "@/lib/fights/scenes";
import { createPlaybackEngine, type Interludes } from "@/lib/playbackEngine";
import { Schedule } from "@/lib/video/schedule";
import { useWarStore } from "@/store/warStore";
import type { Keyframe } from "@/types/war";

function readData(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`../public/data/${name}`, import.meta.url), "utf8"));
}

const atlas = new Atlas(
  readData("countries-50m.json") as ConstructorParameters<typeof Atlas>[0],
  readData("country-stats.json") as CountryStats,
);

const fought = new Map<string, BattleResult>();

/** Wars take a while, and the tests ask for the same ones. */
function battle(lineup: string[][], seconds: number, seed: number): BattleResult {
  const key = JSON.stringify([lineup, seconds, seed]);
  const known = fought.get(key) ?? fight(lineup, seconds, seed);
  fought.set(key, known);
  return known;
}

function fight(lineup: string[][], seconds: number, seed: number): BattleResult {
  const roster = atlas.countries(lineup.flat());
  return runBattle(
    {
      sides: lineup.map((ids, i) => ({
        id: `side-${i}`,
        name: `Alliance ${i + 1}`,
        fill: "#dc2626",
        border: "#ffffff",
        countries: ids.flatMap((id) => roster.get(id) ?? []).sort((a, b) => b.troops - a.troops),
      })),
      balance: "real",
      seconds,
      seed,
      startDay: 20_800,
      frame: { width: 1264, height: 716 },
    },
    atlas.isLand,
  );
}

const SCENES = Object.keys(FIGHT_SCENES) as FightSceneId[];
const WARS: [string[][], number][] = [
  [[["DEU"], ["FRA"]], 24],
  [[["DEU"], ["FRA"]], 45],
  [[["ESP"], ["FRA"]], 80],
  [[["MYS"], ["THA"]], 45],
  [[["USA", "GBR", "CAN"], ["RUS", "CHN"]], 80],
  [[["IND"], ["PAK"], ["CHN"]], 45],
  [[["LUX"], ["BEL"]], 24],
];

describe("the fights of a war", { timeout: 60_000 }, () => {
  it("are few, in order and well apart", () => {
    for (const [lineup, seconds] of WARS) {
      for (const seed of [1, 2]) {
        const { fights, keyframes } = battle(lineup, seconds, seed);
        const limit = seconds <= 30 ? 2 : seconds <= 60 ? 3 : 4;
        expect(fights.length).toBeGreaterThan(0);
        expect(fights.length).toBeLessThanOrEqual(limit);
        fights.forEach(({ position }, i) => {
          expect(position).toBeGreaterThan(0);
          expect(position).toBeLessThan(keyframes.length - 1);
          if (i > 0) expect(position - fights[i - 1]!.position).toBeGreaterThan(1.5);
        });
      }
    }
  });

  it("end with the biggest, won by whoever wins the war", () => {
    for (const [lineup, seconds] of WARS) {
      for (const seed of [1, 2]) {
        const { fights, factions, outcome } = battle(lineup, seconds, seed);
        const last = fights.at(-1)!;
        expect(factions[last.winner.side]?.id).toBe(outcome.winnerId);
        expect(["bombing", "finale"]).toContain(FIGHT_SCENES[last.scene].kind);
      }
    }
  });

  it("never have a side fight itself, and carry the flags of those who are there", () => {
    for (const [lineup, seconds] of WARS) {
      const labels = lineup.map((ids) =>
        [...atlas.countries(ids).values()].map((country) => country.name),
      );
      for (const { winner, loser, at } of battle(lineup, seconds, 1).fights) {
        expect(winner.side).not.toBe(loser.side);
        expect(labels[winner.side]).toContain(winner.flag.label);
        expect(labels[loser.side]).toContain(loser.flag.label);
        expect(Math.abs(at[0])).toBeLessThanOrEqual(180);
        expect(Math.abs(at[1])).toBeLessThan(85);
      }
    }
  });

  it("are over before the loser gives up, and never without one", () => {
    const small: [string[][], number][] = [[[["VAT"], ["ITA"]], 24], [[["GBR"], ["ARG"]], 24]];
    for (const [lineup, seconds] of [...WARS, ...small]) {
      for (const seed of [1, 2, 3]) {
        const { fights, log } = battle(lineup, seconds, seed);
        expect(fights.length).toBeGreaterThan(0);
        for (const { position, loser } of fights) {
          const end = log.find(({ kind, flag, text }) =>
            kind === "surrender" && (flag?.label === loser.flag.label || text.startsWith(loser.flag.label)),
          );
          if (end) expect(position).toBeLessThan(end.position);
        }
      }
    }
  });

  it("are the same for the same war", () => {
    const [a, b] = [1, 2].map(() => fight([["DEU"], ["FRA"]], 45, 5)) as [BattleResult, BattleResult];
    expect(a.fights).toEqual(b.fights);
  });
});

describe("the way into a fight and back", () => {
  it("covers the map for the whole fight and leaves it as it was", () => {
    for (const id of SCENES) {
      const { from, to } = FIGHT_SCENES[id];
      const seconds = fightSeconds(id);
      expect(fightMoment(id, 0)).toMatchObject({ at: from, cover: 0, zoom: 0, approach: 0 });
      expect(fightMoment(id, seconds / 2)).toMatchObject({ cover: 1, scale: 1 });
      const end = fightMoment(id, seconds);
      expect(end.cover).toBe(0);
      expect(end.zoom).toBeCloseTo(0, 9);
      let before = from;
      for (let s = 0; s <= seconds; s += 0.05) {
        const { at } = fightMoment(id, s);
        expect(at).toBeGreaterThanOrEqual(before);
        expect(at).toBeLessThan(to);
        before = at;
      }
    }
  });

  it("dives towards the place where it happens", () => {
    const pose = { center: [10, 50] as [number, number], zoom: 4, bearing: 0, pitch: 0 };
    const cue = { at: [20, 40], scene: "duel" } as unknown as FightCue;
    const near = divePose(pose, cue, fightMoment("duel", 0.94));
    expect(near.center[0]).toBeCloseTo(20, 1);
    expect(near.zoom).toBeGreaterThan(6);
    expect(divePose(pose, cue, fightMoment("duel", 0))).toEqual(pose);
  });
});

const keyframe = (id: string, transitionMs: number): Keyframe => ({
  id,
  scene: EMPTY_SCENE,
  camera: { center: [0, 0], zoom: 4, bearing: 0, pitch: 0 },
  transitionMs,
});

describe("a video with fights", () => {
  const keyframes = [keyframe("a", 2000), keyframe("b", 3000), keyframe("c", 9999)];
  const cues = [
    { position: 0.5, scene: "assault" },
    { position: 1.5, scene: "bombing" },
  ] as unknown as FightCue[];

  it("is longer by exactly the fights", () => {
    const [plain, full] = [new Schedule(keyframes, 30), new Schedule(keyframes, 30, cues)];
    const added = fightSeconds("assault") + fightSeconds("bombing");
    expect(full.seconds - plain.seconds).toBeCloseTo(added, 1);
  });

  it("stands still for each of them once, and shows all of the war", () => {
    const schedule = new Schedule(keyframes, 30, cues);
    const moments = Array.from({ length: schedule.frames }, (_, i) => schedule.momentAt(i));
    expect(moments.at(-1)).toEqual({ position: 2, fight: null });
    let before = 0;
    for (const { position, fight } of moments) {
      expect(position).toBeGreaterThanOrEqual(before);
      if (fight) expect(position).toBe(fight.cue.position);
      before = position;
    }
    const shown = moments.flatMap(({ fight }) => (fight ? [fight.cue] : []));
    expect(new Set(shown)).toEqual(new Set(cues));
    expect(shown.length / 30).toBeCloseTo(fightSeconds("assault") + fightSeconds("bombing"), 0);
  });
});

describe("playback with interludes", () => {
  function setUp(lengthMs: number, isThere = true, map: unknown = null) {
    let frame: ((now: number) => void) | null = null;
    let now = 0;
    const engine = createPlaybackEngine({
      getMap: () => map as MapLibreMap | null,
      getGeoClient: () => ({ computeTransition: () => Promise.resolve([]) }),
      requestFrame: (callback) => {
        frame = callback;
        return 1;
      },
      cancelFrame: () => {
        frame = null;
      },
      whenIdle: () => () => undefined,
    });
    let left = lengthMs;
    const interludes = {
      positions: [0.5],
      begin: vi.fn(() => isThere),
      advance: vi.fn((elapsed: number) => (left -= elapsed) > 0),
      hold: vi.fn(),
      end: vi.fn(),
      poseAt: (pose) => pose,
    } satisfies Interludes;
    const keyframes = [keyframe("a", 1000), keyframe("b", 1000), keyframe("c", 1000)];
    useWarStore.setState({ keyframes, scene: keyframes[0]!.scene });
    engine.seek(0);
    engine.setInterludes(interludes);
    const run = (ms: number) => {
      for (let i = 0; i < ms / 50; i += 1) {
        now += 50;
        const callback = frame;
        frame = null;
        callback?.(now);
      }
    };
    const position = () => useWarStore.getState().playback.position;
    return { engine, interludes, run, position };
  }

  it("stops for one, then goes on from there", () => {
    const { engine, interludes, run, position } = setUp(1000);
    engine.play();
    run(700);
    expect(interludes.begin).toHaveBeenCalledWith(0);
    expect(position()).toBe(0.5);
    run(400);
    expect(position()).toBe(0.5);
    run(800);
    expect(interludes.end).toHaveBeenCalledOnce();
    expect(position()).toBeGreaterThan(0.8);
    expect(interludes.begin).toHaveBeenCalledOnce();
    engine.dispose();
  });

  it("holds it while paused and drops it on a jump", () => {
    const { engine, interludes, run, position } = setUp(1000);
    engine.play();
    run(700);
    engine.pause();
    expect(interludes.hold).toHaveBeenCalled();
    expect(interludes.end).not.toHaveBeenCalled();
    engine.play();
    run(200);
    expect(position()).toBe(0.5);
    engine.seek(1.2);
    expect(interludes.end).toHaveBeenCalledOnce();
    run(300);
    expect(position()).toBeGreaterThan(1.3);
    engine.dispose();
  });

  it("leaves the map where it found it, also when skipped or taken away while paused", () => {
    for (const leave of ["skipInterlude", "setInterludes"] as const) {
      let zoom = 0;
      const map = {
        jumpTo: (pose: { zoom: number }) => (zoom = pose.zoom),
        getCenter: () => ({ wrap: () => ({ lng: 0, lat: 0 }) }),
        getZoom: () => zoom,
        getBearing: () => 0,
        getPitch: () => 0,
        getContainer: () => ({ clientWidth: 1264, clientHeight: 716 }),
      };
      const { engine, interludes, run } = setUp(60_000, true, map);
      useWarStore.setState((s) => ({ settings: { ...s.settings, followCamera: true } }));
      const before = zoom;
      interludes.poseAt = (pose) => ({ ...pose, zoom: pose.zoom + 2 });
      engine.play();
      run(1500);
      expect(zoom).toBeCloseTo(before + 2, 5);
      engine.pause();
      if (leave === "skipInterlude") engine.skipInterlude();
      else engine.setInterludes(null);
      expect(zoom).toBeCloseTo(before, 5);
      engine.dispose();
    }
  });

  it("can be skipped, and is left out when there is nothing to show", () => {
    const first = setUp(60_000);
    first.engine.play();
    first.run(700);
    first.engine.skipInterlude();
    first.run(300);
    expect(first.position()).toBeGreaterThan(0.6);
    first.engine.dispose();
    const second = setUp(60_000, false);
    second.engine.play();
    second.run(800);
    expect(second.interludes.advance).not.toHaveBeenCalled();
    expect(second.position()).toBeGreaterThan(0.6);
    second.engine.dispose();
  });
});
