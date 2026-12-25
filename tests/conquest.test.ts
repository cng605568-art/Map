import { readFileSync } from "node:fs";
import type { Position } from "geojson";
import { describe, expect, it } from "vitest";
import { planBatches } from "@/components/map/tools/conquestLayer";
import { Atlas } from "@/lib/battle/atlas";
import { runBattle } from "@/lib/battle/director";
import { Curve } from "@/lib/conquest/curve";
import { spreadOf, WarMap, WarMoment } from "@/lib/conquest/flow";
import { toMesh, worldX, worldY } from "@/lib/conquest/mesh";
import { pacedShare } from "@/lib/conquest/pace";
import type { Mesh } from "@/lib/conquest/types";
import { WarReel } from "@/lib/conquest/watch";
import { animateTransition } from "@/lib/frontMorph";
import { DEFAULT_CAMERA, EMPTY_SCENE } from "@/lib/constants";
import type { Keyframe, Territory, TerritoryMap } from "@/types/war";

function readData(name: string) {
  return JSON.parse(readFileSync(new URL(`../public/data/${name}`, import.meta.url), "utf8"));
}

const atlas = new Atlas(readData("countries-50m.json"), readData("country-stats.json"));

function war(lineup: string[][], seed = 7) {
  const roster = atlas.countries(lineup.flat());
  return runBattle(
    {
      sides: lineup.map((ids, i) => ({
        id: `side-${i}`,
        name: `Side ${i}`,
        fill: "#ff0000",
        border: "#ff0000",
        countries: ids.flatMap((id) => roster.get(id) ?? []),
      })),
      balance: "even",
      seconds: 24,
      seed,
      startDay: 20_800,
      frame: { width: 1264, height: 716 },
    },
    atlas.isLand,
  );
}

/** Area of a mesh in units of the flat world. */
function areaOf({ points, triangles }: Mesh): number {
  let sum = 0;
  for (let i = 0; i < triangles.length; i += 3) {
    const [a, b, c] = [triangles[i]! * 2, triangles[i + 1]! * 2, triangles[i + 2]! * 2];
    sum +=
      Math.abs(
        (points[b]! - points[a]!) * (points[c + 1]! - points[a + 1]!) -
          (points[c]! - points[a]!) * (points[b + 1]! - points[a + 1]!),
      ) / 2;
  }
  return sum;
}

function flatArea(territory: Territory | undefined): number {
  let area = 0;
  for (const polygon of territory?.coordinates ?? []) {
    polygon.forEach((ring, index) => {
      let sum = 0;
      for (let i = 1; i < ring.length; i += 1) {
        const [a, b] = [ring[i - 1]!, ring[i]!];
        sum += (worldX(a[0]!) * worldY(b[1]!) - worldX(b[0]!) * worldY(a[1]!)) / 2;
      }
      area += (index === 0 ? 1 : -1) * Math.abs(sum);
    });
  }
  return area;
}

function box(west: number, south: number, east: number, north: number): Position[][] {
  return [
    [
      [west, south],
      [east, south],
      [east, north],
      [west, north],
      [west, south],
    ],
  ];
}

const land = (...polygons: Position[][][]): Territory => ({
  type: "MultiPolygon",
  coordinates: polygons,
});

describe("Curve", () => {
  it("goes through every value and never past the ones beside it", () => {
    const values = [0, 1, 1, 4, 3, 3.5];
    const curve = new Curve(values);
    values.forEach((value, i) => expect(curve.at(i)).toBeCloseTo(value, 10));
    for (let at = 0; at < 5; at += 0.01) {
      const [a, b] = [values[Math.floor(at)]!, values[Math.floor(at) + 1]!];
      expect(curve.at(at)).toBeGreaterThanOrEqual(Math.min(a, b) - 1e-9);
      expect(curve.at(at)).toBeLessThanOrEqual(Math.max(a, b) + 1e-9);
    }
  });

  it("does not change speed abruptly", () => {
    const curve = new Curve([0, 2, 3, 9, 10]);
    const speed = (at: number) => (curve.at(at + 1e-4) - curve.at(at - 1e-4)) / 2e-4;
    for (const joint of [1, 2, 3]) {
      expect(speed(joint - 1e-3)).toBeCloseTo(speed(joint + 1e-3), 1);
    }
  });
});

describe("the film of a war", () => {
  const { film, keyframes } = war([["DEU"], ["FRA"]]);
  const map = new WarMap(film);
  const end = film.ticks.at(-1)!;
  const held = (moment: WarMoment) => {
    const counts = [0, 0];
    for (let entry = 0; entry < map.count; entry += 1) counts[moment.holderAt(entry)]! += 1;
    return counts;
  };

  it("starts with everybody at home and ends with one holder", () => {
    const moment = new WarMoment(map, spreadOf(film));
    moment.seek(0);
    film.cells.forEach((cell, entry) => {
      expect(moment.shares[entry * 2 + film.home[cell]!]).toBeCloseTo(1, 4);
    });
    moment.seek(end);
    expect(Math.min(...held(moment))).toBe(0);
  });

  it("moves on every single frame of a 60 Hz screen while there is fighting", () => {
    const moment = new WarMoment(map, spreadOf(film));
    const perFrame = end / (film.seconds * 60);
    moment.seek(end * 0.4);
    let still = 0;
    let largest = 0;
    for (let frame = 1; frame <= 120; frame += 1) {
      const before = moment.shares.slice();
      moment.seek(end * 0.4 + frame * perFrame);
      let change = 0;
      for (let i = 0; i < before.length; i += 1) {
        change = Math.max(change, Math.abs(moment.shares[i]! - before[i]!));
      }
      if (change < 1e-5) still += 1;
      largest = Math.max(largest, change);
    }
    expect(still).toBe(0);
    // No spot jumps: a front that takes a square in one frame would score 1.
    expect(largest).toBeLessThan(0.12);
  });

  it("looks the same whichever way a moment is reached", () => {
    const direct = new WarMoment(map, spreadOf(film));
    const wandering = new WarMoment(map, spreadOf(film));
    direct.seek(end * 0.55);
    for (const at of [0.2, 0.9, 1, 0.1, 0, 0.7, 0.55]) wandering.seek(end * at);
    for (let i = 0; i < direct.shares.length; i += 7) {
      expect(wandering.shares[i]).toBeCloseTo(direct.shares[i]!, 3);
    }
  });

  it("covers the land of both countries exactly", () => {
    const opening = keyframes[0]!.scene.territories;
    film.lands.forEach((mesh, i) => {
      const area = flatArea(opening[`side-${i}`]);
      expect(areaOf(mesh) / area).toBeCloseTo(1, 3);
    });
  });

  it("keeps numbers near the front, readable, and gliding", () => {
    expect(film.troops.length).toBeGreaterThan(3);
    const reel = new WarReel(film);
    let seen = new Map<string, { x: number; y: number; rotation: number }>();
    for (let position = 0; position <= keyframes.length - 1; position += 1 / 120) {
      const { troops } = reel.markersAt(position);
      const next: typeof seen = new Map();
      expect(new Set(troops.map((troop) => troop.id)).size).toBe(troops.length);
      for (const { id, position: at, rotation } of troops) {
        expect(Math.abs(rotation)).toBeLessThanOrEqual(60);
        const now = {
          x: worldX(at[0]) / film.grid.cell,
          y: worldY(at[1]) / film.grid.cell,
          rotation,
        };
        const before = seen.get(id);
        if (before) {
          expect(Math.hypot(now.x - before.x, now.y - before.y)).toBeLessThan(0.6);
          expect(Math.abs(now.rotation - before.rotation)).toBeLessThan(2.5);
        }
        next.set(id, now);
      }
      seen = next;
    }
  });
});

describe("a war across the date line", () => {
  it("is laid out in one piece", () => {
    const { film } = war([["USA"], ["RUS"]]);
    const [usa, russia] = film.lands as [Mesh, Mesh];
    expect(usa.east - usa.west).toBeLessThan(0.7);
    expect(russia.east - russia.west).toBeLessThan(0.7);
  });
});

describe("the film of a transition", () => {
  const from: TerritoryMap = {
    red: land(box(0, 0, 10, 10)),
    blue: land(box(10, 0, 20, 10)),
    green: land(box(30, 0, 35, 5)),
  };
  const to: TerritoryMap = {
    red: land(box(0, 0, 14, 10)),
    blue: land(box(14, 0, 20, 10)),
    green: from.green!,
  };

  it("splits the map into land that stays and land that moves, with nothing left over", () => {
    const { film } = animateTransition(from, to, 5);
    const kept = Object.fromEntries(film!.still.map(({ owner, mesh }) => [owner, areaOf(mesh)]));
    expect(kept.red).toBeCloseTo(flatArea(from.red), 6);
    expect(kept.blue).toBeCloseTo(flatArea(to.blue), 6);
    expect(kept.green).toBeCloseTo(flatArea(from.green), 6);
    expect(film!.moving).toHaveLength(1);
    const [strip] = film!.moving;
    expect([strip!.from, strip!.to]).toEqual(["blue", "red"]);
    expect(areaOf(strip!.mesh)).toBeCloseTo(flatArea(land(box(10, 0, 14, 10))), 6);
  });

  it("knows when the front gets where", () => {
    const { film } = animateTransition(from, to, 5);
    const field = film!.fields[film!.moving[0]!.field!]!;
    const arrival = (lng: number, lat: number) => {
      const x = Math.round((worldX(lng) - field.x) / field.step);
      const y = Math.round((worldY(lat) - field.y) / field.step);
      return field.value[y * field.width + x]!;
    };
    expect(arrival(10.1, 5)).toBeLessThan(0.1);
    expect(arrival(13.9, 5)).toBeGreaterThan(0.9);
    expect(arrival(11, 5)).toBeLessThan(arrival(13, 5));
  });

  it("runs backwards where land falls to nobody", () => {
    const { film } = animateTransition({ red: from.red! }, { red: land(box(0, 0, 6, 10)) }, 5);
    const [strip] = film!.moving;
    expect([strip!.from, strip!.to]).toEqual(["red", null]);
    const field = film!.fields[strip!.field!]!;
    const middle = Math.round((worldY(5) - field.y) / field.step) * field.width;
    const at = (lng: number) =>
      field.value[middle + Math.round((worldX(lng) - field.x) / field.step)]!;
    // It is the far end that goes first.
    expect(at(9.8)).toBeLessThan(at(6.3));
  });

  it("does not exist where nothing moves", () => {
    expect(animateTransition(from, from, 5).film).toBeNull();
  });
});

describe("pace across keyframes", () => {
  const keyframe = (id: string, east: number, transitionMs = 2000): Keyframe => ({
    id,
    scene: { ...EMPTY_SCENE, territories: { red: land(box(0, 0, east, 10)) } },
    camera: DEFAULT_CAMERA,
    transitionMs,
  });

  it("does not stop and go", () => {
    const keyframes = [keyframe("a", 10), keyframe("b", 14), keyframe("c", 20), keyframe("d", 23)];
    const width = [10, 14, 20, 23];
    const east = (at: number) => {
      const i = Math.min(2, Math.floor(at));
      return width[i]! + (width[i + 1]! - width[i]!) * pacedShare(keyframes, i, at - i);
    };
    const speed = (at: number) => (east(at + 1e-3) - east(at)) / 1e-3;
    for (const joint of [1, 2]) {
      expect(speed(joint - 2e-3) / speed(joint + 1e-3)).toBeCloseTo(1, 1);
    }
    let last = 0;
    for (let at = 0; at <= 3; at += 0.01) {
      expect(east(at)).toBeGreaterThanOrEqual(last);
      last = east(at);
    }
    expect(speed(0.001)).toBeLessThan(speed(0.5));
  });

  it("leaves both ends of a transition alone", () => {
    const keyframes = [keyframe("a", 10), keyframe("b", 14)];
    expect(pacedShare(keyframes, 0, 0)).toBe(0);
    expect(pacedShare(keyframes, 0, 1)).toBe(1);
    expect(pacedShare([keyframe("a", 10), keyframe("b", 10)], 0, 0.3)).toBe(0.3);
  });
});

describe("sharing out colour channels", () => {
  it("gives up to four owners one each, and splits up more", () => {
    expect(planBatches(["a", "b"])).toEqual([
      { channels: ["a", "b", null, null], hasOthers: false },
    ]);
    expect(planBatches(["a", "b", "c", "d"])).toHaveLength(1);
    const batches = planBatches(["a", "b", "c", "d", "e", "f", "g"]);
    expect(batches.flatMap((batch) => batch.channels.filter(Boolean))).toHaveLength(7);
    expect(batches.every((batch) => batch.hasOthers && batch.channels[3] === null)).toBe(true);
  });
});

describe("toMesh", () => {
  it("leaves holes open", () => {
    const ring = [...box(0, 0, 10, 10), ...box(3, 3, 6, 6)];
    const whole = flatArea(land(box(0, 0, 10, 10)));
    const hole = flatArea(land(box(3, 3, 6, 6)));
    expect(areaOf(toMesh([ring]))).toBeCloseTo(whole - hole, 7);
  });
});
