import fs from "node:fs";
import path from "node:path";
import { area as areaOf, bbox, featureCollection, intersect, multiPolygon, union } from "@turf/turf";
import type { Feature, MultiPolygon, Polygon, Position } from "geojson";
import { feature } from "topojson-client";
import type { GeometryCollection, Topology } from "topojson-specification";
import { describe, expect, it } from "vitest";
import { computeTransition } from "@/lib/frontMorph";
import { interpolateScene } from "@/lib/interpolate";
import { parseProjectFile } from "@/lib/projectIO";
import type { CameraPose, CountryProps, Faction, Keyframe, ProjectFile, Scene } from "../types/war";

function readData(file: string): string {
  return fs.readFileSync(path.join(import.meta.dirname, "..", "public", file), "utf8");
}

function polygonsOf(geometry: Polygon | MultiPolygon): Position[][][] {
  return geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
}

/** Reasons why a ring is not a valid GeoJSON ring. */
function ringProblems(ring: Position[]): string[] {
  const problems: string[] = [];
  const [first, last] = [ring[0], ring.at(-1)];
  if (ring.length < 4) problems.push(`only ${ring.length} points`);
  if (!first || !last || first[0] !== last[0] || first[1] !== last[1]) problems.push("not closed");
  for (const [i, [lng = NaN, lat = NaN]] of ring.entries()) {
    if (!(Math.abs(lng) <= 180 && Math.abs(lat) <= 90)) problems.push(`bad point ${lng},${lat}`);
    const previous = ring[i - 1];
    if (previous && previous[0] === lng && previous[1] === lat) problems.push(`repeats ${lng},${lat}`);
  }
  return problems;
}

/* ------------------------------------------------------------------ */

type CountryTopology = Topology<{ countries: GeometryCollection<CountryProps> }>;

describe("countries-50m.json", () => {
  const topology = JSON.parse(readData("data/countries-50m.json")) as CountryTopology;
  const { features } = feature(topology, topology.objects.countries);
  const byId = new Map(features.map((f) => [f.properties.id, f as Feature<Polygon | MultiPolygon>]));
  const country = (id: string) => {
    const found = byId.get(id);
    if (!found) throw new Error(`No country ${id}`);
    return found;
  };

  it("has one object of countries with unique ids", () => {
    expect(Object.keys(topology.objects)).toEqual(["countries"]);
    expect(features.length).toBeGreaterThan(240);
    expect(byId.size).toBe(features.length);
  });

  it("gives every country exactly an id, a readable name and a usable flag code", () => {
    for (const { properties } of features) {
      expect(Object.keys(properties)).toEqual(["id", "name", "iso2"]);
      expect(properties.name).not.toMatch(/\bIs\.|\bHerz\.|\bRep\.|^-99$/);
      if (properties.iso2 !== null) expect(properties.iso2).toMatch(/^[a-z]{2}$/);
    }
    const code = (id: string) => features.find((f) => f.properties.id === id)?.properties.iso2;
    expect([code("FRA"), code("NOR"), code("KOS")]).toEqual(["fr", "no", "xk"]);
    expect([code("CYN"), code("SOL")]).toEqual([null, null]);
  });

  it("has only valid rings", () => {
    const problems = [...byId].flatMap(([id, { geometry }]) => {
      expect(["Polygon", "MultiPolygon"]).toContain(geometry.type);
      return polygonsOf(geometry).flatMap((polygon) =>
        polygon.flatMap(ringProblems).map((problem) => `${id}: ${problem}`),
      );
    });
    expect(problems).toEqual([]);
  });

  it("matches real land areas", () => {
    const thousandKm2: Record<string, number> = {
      DEU: 357.6, FRA: 543.9, POL: 312.7, ESP: 498.5, ITA: 301.3, GBR: 243.6, UKR: 576.6,
      RUS: 17_098, NOR: 323.8, SWE: 450.3, FIN: 338.4, ROU: 238.4, TUR: 783.6, GRC: 132,
      MYS: 330.8, BRA: 8_516, AUS: 7_692, CRM: 27, GUF: 83.5, NSV: 61,
    };
    for (const [id, expected] of Object.entries(thousandKm2)) {
      const measured = areaOf(country(id)) / 1e9;
      expect(Math.abs(measured / expected - 1), `${id}: ${measured}`).toBeLessThan(0.03);
    }
  });

  it("keeps overseas parts out of the home country", () => {
    const [west, south, east, north] = bbox(country("FRA"));
    expect(west).toBeGreaterThan(-6);
    expect(south).toBeGreaterThan(41);
    expect(east).toBeLessThan(10);
    expect(north).toBeLessThan(52);
  });

  it("shares borders without slivers", () => {
    const holes = (f: Feature<Polygon | MultiPolygon>) =>
      polygonsOf(f.geometry).reduce((sum, polygon) => sum + polygon.length - 1, 0);
    // Andorra fills the gap that France and Spain leave between them.
    for (const ids of ["DEU POL", "FRA ESP AND", "FRA DEU", "UKR CRM", "BLR UKR"]) {
      const parts = ids.split(" ").map(country);
      const merged = union(featureCollection(parts));
      expect(merged, ids).not.toBeNull();
      if (!merged) continue;
      expect(holes(merged), ids).toBe(parts.reduce((sum, part) => sum + holes(part), 0));
      const total = parts.reduce((sum, part) => sum + areaOf(part), 0);
      expect(Math.abs(areaOf(merged) - total), ids).toBeLessThan(1e4);
    }
  });
});

/* ------------------------------------------------------------------ */

/** The pooled layout documented in lib/projectIO.ts. */
interface PooledProject extends Omit<ProjectFile, "scene" | "keyframes"> {
  scene: number;
  keyframes: (Omit<Keyframe, "scene"> & { scene: number })[];
  pools: {
    scenes: (Omit<Scene, "territories"> & { territories: number })[];
    territories: Record<string, number>[];
    shapes: number[][];
    polygons: Position[][][];
  };
}

describe("europe-1939.json", () => {
  const text = readData("scenarios/europe-1939.json");
  const project = JSON.parse(text) as PooledProject;
  const { pools } = project;
  const factionIds = project.factions.map((f: Faction) => f.id);

  const at = <T>(list: readonly T[], index: number): T => {
    const item = list[index];
    if (item === undefined) throw new Error(`Nothing at index ${index}`);
    return item;
  };
  const scenes = project.keyframes.map((k) => at(pools.scenes, k.scene));
  const shapes = pools.shapes.map((list) => list.map((index) => at(pools.polygons, index)));

  it("is a small, current project file", () => {
    expect(project.format).toBe("frontline-studio");
    expect(project.version).toBe(1);
    expect(text.length).toBeLessThan(1_250_000);
  });

  it("opens on its first keyframe, so Play starts where the visitor is", () => {
    expect(project.scene).toBe(project.keyframes[0]?.scene);
    expect(project.camera).toEqual(project.keyframes[0]?.camera);
  });

  it("has unique keyframes in date order with gentle cameras", () => {
    expect(new Set(project.keyframes.map((k) => k.id)).size).toBe(project.keyframes.length);
    const times = scenes.map((s) => Date.parse(`${s.date} UTC`));
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(times.every(Number.isFinite)).toBe(true);
    for (const [i, { camera, transitionMs }] of project.keyframes.entries()) {
      const { zoom, pitch, bearing }: CameraPose = camera;
      expect(zoom).toBeGreaterThan(3.5);
      expect(zoom).toBeLessThan(6);
      expect(pitch).toBeLessThanOrEqual(25);
      expect(Math.abs(bearing)).toBeLessThanOrEqual(10);
      // Fronts need time to be followed; a cut to the next theatre may be brisker.
      const isCameraMove = scenes[i]?.territories === scenes[i + 1]?.territories;
      expect(transitionMs).toBeGreaterThanOrEqual(isCameraMove ? 1500 : 2200);
      expect(transitionMs).toBeLessThanOrEqual(4000);
    }
  });

  it("refers only to factions that exist", () => {
    for (const scene of scenes) {
      const land = at(pools.territories, scene.territories);
      for (const record of [land, scene.casualties, scene.allies]) {
        expect(Object.keys(record).sort()).toEqual([...factionIds].sort());
      }
      for (const { factionId } of scene.troops) {
        if (factionId !== null) expect(factionIds).toContain(factionId);
      }
    }
  });

  it("never lets casualties fall", () => {
    for (const id of factionIds) {
      const counts = scenes.map((s) => s.casualties[id] ?? NaN);
      expect(counts).toEqual([...counts].sort((a, b) => a - b));
    }
    expect(scenes.some((s) => Object.values(s.casualties).includes(1_648_118))).toBe(true);
  });

  it("has unique, in-range markers and no remote images", () => {
    for (const scene of scenes) {
      const markers = [...scene.troops, ...scene.stamps];
      expect(new Set(markers.map((m) => m.id)).size).toBe(markers.length);
      expect(scene.troops.length).toBeGreaterThanOrEqual(2);
      expect(scene.troops.length).toBeLessThanOrEqual(6);
      for (const { rotation } of scene.troops) expect(Math.abs(rotation)).toBeLessThanOrEqual(60);
      for (const { scale } of markers) {
        expect(scale).toBeGreaterThanOrEqual(0.5);
        expect(scale).toBeLessThanOrEqual(2.5);
      }
      for (const flag of Object.values(scene.allies).flat()) {
        expect(flag.code).toMatch(/^[a-z]{2}$/);
        expect(flag.src).toBeNull();
      }
      expect(scene.pip).toBeNull();
    }
  });

  it("has only valid rings", () => {
    const problems = shapes.flatMap((polygons, shape) =>
      polygons.flat().flatMap(ringProblems).map((problem) => `shape ${shape}: ${problem}`),
    );
    expect(problems).toEqual([]);
  });

  it("never gives one place to two factions", { timeout: 30_000 }, () => {
    const checked = new Set<string>();
    for (const scene of scenes) {
      const land = Object.values(at(pools.territories, scene.territories));
      for (const [i, a] of land.entries()) {
        for (const b of land.slice(i + 1)) {
          const pair = `${a}-${b}`;
          if (checked.has(pair)) continue;
          checked.add(pair);
          const shared = intersect(
            featureCollection([multiPolygon(at(shapes, a)), multiPolygon(at(shapes, b))]),
          );
          expect(shared ? areaOf(shared) / 1e6 : 0, `${scene.date}, shapes ${pair}`).toBeLessThan(1);
        }
      }
    }
  });

  it("keeps every counter off enemy land while the fronts move", { timeout: 60_000 }, () => {
    const holds = (coordinates: Position[][][], [x = 0, y = 0]: Position) => {
      let inside = false;
      for (const ring of coordinates.flat()) {
        for (const [i, [bx = 0, by = 0]] of ring.entries()) {
          const [ax = 0, ay = 0] = ring[i - 1] ?? [bx, by];
          if (ay > y !== by > y && x < ax + ((bx - ax) * (y - ay)) / (by - ay)) inside = !inside;
        }
      }
      return inside;
    };
    const { keyframes } = parseProjectFile(text);
    const strays: string[] = [];
    for (const [i, { scene: from }] of keyframes.entries()) {
      const to = keyframes[i + 1]?.scene;
      if (!to) break;
      const steps = 12;
      const states = computeTransition(from.territories, to.territories, steps);
      for (const [k, territories] of [from.territories, ...states].entries()) {
        const { troops, date } = interpolateScene(from, to, k / (steps + 1), territories);
        for (const { id, factionId, position } of troops) {
          for (const [holder, land] of Object.entries(territories)) {
            if (factionId === null || holder === factionId || !land) continue;
            if (holds(land.coordinates, position)) strays.push(`${date}: ${id} stands in ${holder}`);
          }
        }
      }
    }
    expect(strays).toEqual([]);
  });
});
