import { difference, featureCollection, multiPolygon } from "@turf/turf";
import type { MultiPolygon, Polygon, Position } from "geojson";
import { describe, expect, it, vi } from "vitest";
import { createGeoClient } from "@/lib/geoClient";
import { combineTerritory, sweptBrush, unionTerritory } from "@/lib/geoOperations";
import { BrushPath, sweepBetween } from "@/lib/geo/brush";
import { PaintEngine, combine, repairRegion } from "@/lib/geo/engine";
import { type Region, SCALE, makeRing, regionAreaKm2, regionContains, reverseRing } from "@/lib/geo/fixed";
import { createGeoHost } from "@/lib/geo/host";
import { type OverlayOp, overlay } from "@/lib/geo/overlay";
import type { OpenPort } from "@/lib/geo/port";
import type { EngineReply, EngineRequest } from "@/lib/geo/protocol";
import { groupPolygons, hasCrossings, toRegion, toTerritory } from "@/lib/geo/region";
import { packGeometry, readPolygons, unpackTerritory } from "@/lib/geo/transfer";
import type { CountryCollection, Territory, TerritoryMap, TerritoryUpdate } from "@/types/war";

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function random(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function box(west: number, south: number, east: number, north: number): Polygon {
  return {
    type: "Polygon",
    coordinates: [[[west, south], [east, south], [east, north], [west, north], [west, south]]],
  };
}

/** Flat area scaled by latitude. Turf's spherical one credits hairline rings with false area. */
function flatKm2(territory: Territory): number {
  let total = 0;
  for (const polygon of territory?.coordinates ?? []) {
    polygon.forEach((ring, k) => {
      const [ox, oy] = ring[0]! as [number, number];
      let sum = 0;
      for (let i = 0; i + 1 < ring.length; i += 1) {
        const [ax, ay] = ring[i]! as [number, number];
        const [bx, by] = ring[i + 1]! as [number, number];
        sum += (ax - ox) * (by - oy) - (bx - ox) * (ay - oy);
      }
      const km2 = (Math.abs(sum) / 2) * 111.195 ** 2 * Math.cos((oy * Math.PI) / 180);
      total += k === 0 ? km2 : -km2;
    });
  }
  return total;
}

/** Area covered by exactly one of two territories. */
function mismatchKm2(a: Territory, b: Territory): number {
  if (!a || !b) return flatKm2(a) + flatKm2(b);
  const one = (p: MultiPolygon, q: MultiPolygon) => {
    const left = difference(
      featureCollection([multiPolygon(p.coordinates), multiPolygon(q.coordinates)]),
    );
    if (!left) return 0;
    const { geometry } = left;
    return flatKm2({
      type: "MultiPolygon",
      coordinates: geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates,
    });
  };
  return one(a, b) + one(b, a);
}

/** Problems that would show on the map or trip up other tools. */
function defects(region: Region): string[] {
  const found: string[] = [];
  if (hasCrossings(region)) found.push("crossing edges");
  for (const { c } of region) {
    const seen = new Set<string>();
    for (let i = 0; i < c.length; i += 2) seen.add(`${c[i]},${c[i + 1]}`);
    if (seen.size !== c.length / 2) found.push("ring visits a vertex twice");
    if (c.length < 6) found.push("degenerate ring");
  }
  if (groupPolygons(region).flat().length !== region.length) found.push("hole without an outer");
  return found;
}

const COLUMNS = 6;
const ROWS = 4;

/**
 * Twenty-four countries of 3 by 2.5 degrees between (0, 44) and (18, 54). Neighbours share every
 * vertex of their wiggly borders, as in Natural Earth. One contains a lake; two islands lie off
 * the west coast, one of them tiny.
 */
function makeWorld(): CountryCollection {
  const wiggle = (key: number) => {
    const s = Math.sin(key * 127.1) * 43758.5453;
    return s - Math.floor(s) - 0.5;
  };
  const corner = (c: number, r: number): Position => [
    c * 3 + wiggle(c * 31 + r * 17) * 0.6,
    44 + r * 2.5 + wiggle(c * 13 + r * 57 + 5) * 0.5,
  ];
  const side = (a: Position, b: Position, key: number): Position[] => {
    const out: Position[] = [];
    for (let i = 0; i < 14; i += 1) {
      const t = i / 14;
      // Fades out at the corners, where four borders meet and must not cross.
      const bend = 0.3 * Math.sin(Math.PI * t);
      out.push([
        Math.round((a[0]! + (b[0]! - a[0]!) * t + wiggle(key * 71 + i) * bend) * 1e6) / 1e6,
        Math.round((a[1]! + (b[1]! - a[1]!) * t + wiggle(key * 37 + i * 3 + 9) * bend) * 1e6) / 1e6,
      ]);
    }
    return out;
  };
  const along = (c: number, r: number) => side(corner(c, r), corner(c + 1, r), 1000 + c * 10 + r);
  const up = (c: number, r: number) => side(corner(c, r), corner(c, r + 1), 3000 + c * 10 + r);
  const back = (line: Position[], end: Position[]): Position[] => [end[0]!, ...line.slice(1).reverse()];

  const features: CountryCollection["features"] = [];
  const add = (id: string, coordinates: Position[][][]) =>
    features.push({
      type: "Feature",
      properties: { id, name: id, iso2: null },
      geometry: { type: "MultiPolygon", coordinates },
    });
  for (let r = 0; r < ROWS; r += 1) {
    for (let c = 0; c < COLUMNS; c += 1) {
      const ring = [
        ...along(c, r),
        ...up(c + 1, r),
        ...back(along(c, r + 1), along(c + 1, r + 1)),
        ...back(up(c, r), up(c, r + 1)),
      ];
      const polygon = [[...ring, ring[0]!]];
      if (c === 2 && r === 1) polygon.push(box(7, 47.4, 7.8, 48).coordinates[0]!.toReversed());
      const islands =
        c === 0 && r === 2 ? [box(-2, 49.6, -1.2, 50.3).coordinates, box(-0.9, 50, -0.85, 50.04).coordinates] : [];
      add(`${c}:${r}`, [polygon, ...islands]);
    }
  }
  return { type: "FeatureCollection", features };
}

const world = makeWorld();
const land = repairRegion(world.features.flatMap((f) => readPolygons(f.geometry)));

function country(id: string): MultiPolygon {
  const found = world.features.find((f) => f.properties.id === id);
  if (found?.geometry.type !== "MultiPolygon") throw new Error(`No country ${id}`);
  return found.geometry;
}

function bloc(test: (c: number, r: number) => boolean): Region {
  return repairRegion(
    world.features
      .filter((f) => {
        const [c = 0, r = 0] = f.properties.id.split(":").map(Number);
        return test(c, r);
      })
      .flatMap((f) => readPolygons(f.geometry)),
  );
}

function makeEngine(): PaintEngine {
  const engine = new PaintEngine();
  engine.setLand(world.features.flatMap((f) => readPolygons(f.geometry)));
  engine.setTerritory("red", bloc((c) => c < 2));
  engine.setTerritory("blue", bloc((c) => c === 2 || c === 3));
  engine.setTerritory("purple", bloc((c, r) => c > 3 && r > 0));
  return engine;
}

const FACTIONS = ["red", "blue", "purple"];

/* ------------------------------------------------------------------ */
/* Overlay                                                             */
/* ------------------------------------------------------------------ */

describe("overlay", () => {
  it("agrees with Turf on wiggly countries and random brushes", () => {
    const rand = random(11);
    const subjects = [bloc((c) => c < 3), bloc((c, r) => (c + r) % 2 === 0), land];
    for (let i = 0; i < 24; i += 1) {
      const subject = subjects[i % 3]!;
      const at: Position = [-3 + rand() * 24, 43 + rand() * 12];
      const to: Position = [at[0]! + rand() * 4 - 2, at[1]! + rand() * 3 - 1.5];
      const clip = sweepBetween(at, to, 10 + rand() * 240);
      for (const op of ["union", "difference", "intersection"] as const) {
        const { region, deltaKm2 } = overlay(subject, clip, op);
        const expected = combineTerritory(toTerritory(subject), toTerritory(clip), op);
        expect(mismatchKm2(toTerritory(region), expected)).toBeLessThan(0.05);
        expect(defects(region)).toEqual([]);
        if (op !== "intersection") {
          expect(deltaKm2).toBeCloseTo(regionAreaKm2(region) - regionAreaKm2(subject), 4);
        }
      }
    }
  });

  it("survives touching, collinear and coincident edges", () => {
    // Everything on a coarse lattice, so shared corners and overlapping sides are the norm.
    const unit = 0.1 * SCALE;
    const rand = random(5);
    const pick = (n: number) => Math.floor(rand() * n);
    const ring = (...points: number[]) => {
      const made = makeRing(Int32Array.from(points, (v) => v * unit));
      return made.area2 < 0 ? reverseRing(made) : made;
    };
    const shape = (): Region => {
      const x = pick(10);
      const y = pick(10);
      const w = 3 + pick(4);
      switch (pick(4)) {
        case 0:
          return [ring(x, y, x + 1 + pick(5), y, x + 6, y + 1 + pick(5), x, y + 6)];
        case 1:
          return [ring(x, y - w, x + w, y, x, y + w, x - w, y)];
        case 2:
          return [ring(x, y, x + w, y, x + w, y + 2, x, y + 2)];
        default:
          return [
            ring(x, y, x + w, y, x + w, y + w, x, y + w),
            reverseRing(ring(x + 1, y + 1, x + w - 1, y + 1, x + w - 1, y + w - 1, x + 1, y + w - 1)),
          ];
      }
    };
    for (let trial = 0; trial < 150; trial += 1) {
      const probes = Array.from({ length: 120 }, () => ({
        x: Math.round((rand() * 24 - 6) * unit) + 0.5,
        y: Math.round((rand() * 24 - 6) * unit) + 0.5,
        held: false,
      }));
      let region: Region = [];
      for (let step = 0; step < 16; step += 1) {
        const clip = shape();
        const op: OverlayOp = step < 2 || rand() < 0.5 ? "union" : rand() < 0.9 ? "difference" : "intersection";
        region = overlay(region, clip, op).region;
        expect(defects(region)).toEqual([]);
        for (const probe of probes) {
          const covered = regionContains(clip, probe.x, probe.y);
          probe.held =
            op === "union" ? probe.held || covered : probe.held && covered === (op === "intersection");
          expect(regionContains(region, probe.x, probe.y)).toBe(probe.held);
        }
      }
    }
  });

  it("keeps shapes that meet at a corner apart", () => {
    const { region } = overlay(toRegion(box(0, 0, 1, 1)), toRegion(box(1, 1, 2, 2)), "union");
    expect(groupPolygons(region)).toHaveLength(2);
    expect(defects(region)).toEqual([]);
  });

  it("starts from a valid world", () => {
    for (const f of world.features) expect(defects(toRegion(f.geometry))).toEqual([]);
  });

  it("dissolves countries into land without inner borders, lakes excepted", () => {
    const polygons = groupPolygons(land);
    // Mainland and two islands; the lake is the only hole.
    expect(polygons).toHaveLength(3);
    expect(polygons.flat()).toHaveLength(4);
    const parts = world.features.reduce((sum, f) => sum + regionAreaKm2(toRegion(f.geometry)), 0);
    expect(regionAreaKm2(land)).toBeCloseTo(parts, 2);
  });

  it("leaves vertices away from the brush bit-identical", () => {
    const { region } = overlay(land, sweepBetween([9, 49], [9, 49], 60), "difference");
    const kept = new Set(toTerritory(region)!.coordinates.flat(2).map(String));
    const lost = toTerritory(land)!.coordinates.flat(2).filter((p) => !kept.has(String(p)));
    // The brush lies well inside the mainland: not one existing vertex may move.
    expect(lost).toEqual([]);
  });

  it("falls back to an unchanged subject rather than throwing on nonsense", () => {
    const bowtie = [makeRing(Int32Array.from([0, 0, 3e7, 3e7, 3e7, 0, 0, 2e7]))];
    for (const op of ["union", "difference", "intersection"] as const) {
      expect(() => combine(bowtie, toRegion(box(0.5, 0.5, 2, 2)), op)).not.toThrow();
    }
  });
});

describe("repairRegion", () => {
  it("merges polygons that overlap or lie side by side", () => {
    const parts = [box(0, 0, 2, 2), box(2, 0, 4, 2), box(1, 1, 3, 3)].flatMap(readPolygons);
    const region = repairRegion(parts);
    expect(groupPolygons(region)).toHaveLength(1);
    expect(regionAreaKm2(region)).toBeCloseTo(
      regionAreaKm2(toRegion(unionTerritory(box(0, 0, 4, 2), box(1, 1, 3, 3)))),
      2,
    );
  });

  it("untangles an outline that crosses itself", () => {
    const eight: Polygon = {
      type: "Polygon",
      coordinates: [[[0, 0], [2, 2], [2, 0], [0, 2.5], [0, 0]]],
    };
    const region = repairRegion(readPolygons(eight));
    expect(defects(region)).toEqual([]);
    expect(region.length).toBeGreaterThan(1);
  });
});

/* ------------------------------------------------------------------ */
/* Strokes                                                             */
/* ------------------------------------------------------------------ */

describe("PaintEngine", () => {
  it("paints the same land as plain Turf, stroke after stroke", () => {
    const engine = makeEngine();
    const rand = random(3);
    for (let n = 0; n < 14; n += 1) {
      const radiusKm = [10, 40, 90, 250][n % 4]!;
      const factionId = n % 5 === 4 ? null : FACTIONS[n % 3]!;
      const landOnly = n % 2 === 0;
      const path: Position[] = [[-1 + rand() * 20, 43 + rand() * 12]];
      while (path.length < 1 + (n % 4)) {
        const [x = 0, y = 0] = path[path.length - 1]!;
        path.push([x + rand() * 6 - 3, y + rand() * 4 - 2]);
      }
      let mask: Territory = sweptBrush(path[0]!, path[0]!, radiusKm).geometry;
      for (let i = 0; i + 1 < path.length; i += 1) {
        mask = unionTerritory(mask, sweptBrush(path[i]!, path[i + 1]!, radiusKm));
      }
      if (landOnly) mask = combineTerritory(mask, toTerritory(land), "intersection");

      const before = new Map(FACTIONS.map((id) => [id, engine.territory(id)]));
      engine.beginStroke({ factionId, radiusKm, landOnly });
      const totals = new Map<string, number>();
      for (const point of path) {
        const { gainedKm2, lostKm2 } = engine.paint([point]);
        if (factionId) totals.set(factionId, (totals.get(factionId) ?? 0) + gainedKm2);
        for (const [id, km2] of Object.entries(lostKm2)) totals.set(id, (totals.get(id) ?? 0) - km2);
      }
      engine.endStroke();

      for (const id of FACTIONS) {
        const after = engine.territory(id);
        const op = id === factionId ? "union" : "difference";
        const expected = combineTerritory(toTerritory(before.get(id)!), mask, op);
        // Pointer paths may be straightened by 1% of the radius.
        const allowed = 0.1 + path.length * radiusKm * radiusKm * 0.02;
        expect(mismatchKm2(toTerritory(after), expected)).toBeLessThan(path.length > 2 ? allowed : 0.05);
        expect(defects(after)).toEqual([]);
        const moved = regionAreaKm2(after) - regionAreaKm2(before.get(id)!);
        expect(Math.abs(moved - (totals.get(id) ?? 0))).toBeLessThan(0.05 + allowed / 50);
      }
      for (const [a, b] of [["red", "blue"], ["blue", "purple"], ["red", "purple"]] as const) {
        const shared = overlay(engine.territory(a), engine.territory(b), "intersection").region;
        expect(regionAreaKm2(shared)).toBeLessThan(0.01);
      }
    }
  });

  it("keeps painted land on the exact vertices of the coast", () => {
    const engine = new PaintEngine();
    engine.setLand(world.features.flatMap((f) => readPolygons(f.geometry)));
    engine.beginStroke({ factionId: "red", radiusKm: 120, landOnly: true });
    engine.paint([[0, 47], [0, 51]]);
    engine.endStroke();
    const painted = engine.territory("red");
    expect(regionAreaKm2(overlay(painted, land, "difference").region)).toBeLessThan(0.001);
    const vertices = new Set(toTerritory(painted)!.coordinates.flat(2).map(String));
    const coast = toTerritory(land)!
      .coordinates.flat(2)
      .filter(([lng = 9, lat = 0]) => lng > -0.5 && lng < 0.6 && lat > 47.2 && lat < 50.8);
    expect(coast.length).toBeGreaterThan(5);
    for (const vertex of coast) expect(vertices.has(String(vertex))).toBe(true);
  });

  it("reports nothing when painting inside one's own land", () => {
    const engine = makeEngine();
    const before = engine.territory("red");
    engine.beginStroke({ factionId: "red", radiusKm: 30, landOnly: true });
    for (let i = 0; i < 20; i += 1) {
      const update = engine.paint([[2 + i * 0.1, 48 + Math.sin(i)]]);
      expect(update.changed.size).toBe(0);
      expect(update.gainedKm2).toBe(0);
      expect(update.lostKm2).toEqual({});
    }
    engine.endStroke();
    expect(engine.territory("red")).toBe(before);
  });

  it("annexes a faction completely", () => {
    const engine = makeEngine();
    engine.setTerritory("dot", toRegion(box(4.9, 48.9, 5.1, 49.1)));
    engine.beginStroke({ factionId: "blue", radiusKm: 100, landOnly: false });
    const update = engine.paint([[5, 49]]);
    engine.endStroke();
    expect(update.changed.get("dot")).toEqual([]);
    expect(update.lostKm2.dot).toBeCloseTo(regionAreaKm2(toRegion(box(4.9, 48.9, 5.1, 49.1))), 3);
    expect(toTerritory(engine.territory("dot"))).toBeNull();
  });

  it("erases to neutral, leaving a hole", () => {
    const engine = makeEngine();
    engine.beginStroke({ factionId: null, radiusKm: 50, landOnly: false });
    const update = engine.paint([[3, 46.2]]);
    engine.endStroke();
    expect(update.gainedKm2).toBe(0);
    expect(Object.keys(update.lostKm2)).toEqual(["red"]);
    expect(engine.territory("red").filter((ring) => ring.area2 < 0)).toHaveLength(1);
    expect(defects(engine.territory("red"))).toEqual([]);
  });

  it("paints on both sides of the antimeridian and up to the poles", () => {
    const engine = new PaintEngine();
    engine.beginStroke({ factionId: "red", radiusKm: 200, landOnly: false });
    engine.paint([[178, 70], [-178, 71], [-176, 84.9]]);
    engine.endStroke();
    const territory = toTerritory(engine.territory("red"))!;
    const lngs = territory.coordinates.flat(2).map(([lng = 0]) => lng);
    expect(Math.max(...lngs)).toBe(180);
    expect(Math.min(...lngs)).toBe(-180);
    expect(territory.coordinates).toHaveLength(2);
    for (const [, lat = 90] of territory.coordinates.flat(2)) expect(lat).toBeLessThanOrEqual(85);
    expect(defects(engine.territory("red"))).toEqual([]);
  });

  it("does not collect vertices over a long, slow stroke", () => {
    const engine = new PaintEngine();
    engine.beginStroke({ factionId: "red", radiusKm: 60, landOnly: false });
    for (let i = 0; i < 1500; i += 1) engine.paint([[i * 0.01, 50]]);
    engine.endStroke();
    const straight = engine.territory("red");
    expect(straight).toHaveLength(1);
    expect(straight[0]!.c.length / 2).toBeLessThan(150);

    // Painting the same ground again must not add any either.
    const engine2 = makeEngine();
    const count = () => FACTIONS.reduce((n, id) => n + engine2.territory(id).reduce((m, r) => m + r.c.length, 0), 0);
    const sweep = (factionId: string) => {
      engine2.beginStroke({ factionId, radiusKm: 40, landOnly: true });
      engine2.paint([[5, 45], [6, 47], [6.5, 52]]);
      engine2.endStroke();
    };
    sweep("red");
    sweep("blue");
    const settled = count();
    for (let i = 0; i < 10; i += 1) {
      sweep("red");
      sweep("blue");
    }
    expect(count()).toBeLessThanOrEqual(settled + 40);
  });

  it("tolerates factions that already overlap", () => {
    const engine = new PaintEngine();
    engine.setTerritory("red", toRegion(box(0, 45, 6, 50)));
    engine.setTerritory("blue", toRegion(box(4, 46, 10, 52)));
    const update = engine.assign("red", readPolygons(box(3, 44, 7, 53)));
    expect(update.changed.size).toBe(2);
    const shared = overlay(engine.territory("red"), engine.territory("blue"), "intersection").region;
    expect(regionAreaKm2(shared)).toBeLessThan(0.001);
  });

  it("assigns neighbours without leaving a seam between them", () => {
    const engine = new PaintEngine();
    let total = 0;
    for (const id of ["1:1", "2:1", "1:2", "2:2"]) {
      total += engine.assign("red", readPolygons(country(id))).gainedKm2;
    }
    const polygons = groupPolygons(engine.territory("red"));
    expect(polygons).toHaveLength(1);
    // Only the lake of 2:1 is left as a hole.
    expect(polygons[0]).toHaveLength(2);
    expect(total).toBeCloseTo(regionAreaKm2(engine.territory("red")), 3);
  });
});

describe("BrushPath", () => {
  it("reduces a straight drag to a single segment", () => {
    const path = new BrushPath(60);
    let settled = 0;
    for (let i = 0; i < 40; i += 1) settled += path.push([[i * 0.05, 50]]).length;
    expect(settled).toBe(0);
    expect(path.tail()!.from.x).toBe(0);
    expect(path.tail()!.to.x).toBeCloseTo(1.95, 9);
  });

  it("follows turns and reversals", () => {
    const path = new BrushPath(20);
    const settled = path.push([[0, 50], [2, 50], [2, 52], [2, 50.5]]);
    expect(settled).toHaveLength(2);
    expect(path.tail()!.to.x).toBe(2);
  });
});

describe("transfer", () => {
  it("round-trips territory through its packed form", () => {
    const territory = toTerritory(land)!;
    expect(unpackTerritory(packGeometry(territory))).toEqual(territory);
    expect(unpackTerritory(packGeometry(null))).toBeNull();
  });
});

/* ------------------------------------------------------------------ */
/* Client                                                              */
/* ------------------------------------------------------------------ */

/** A worker that answers only when told to, so that every interleaving can be tried. */
function manualWorker() {
  const inbox: EngineRequest[] = [];
  const seen: EngineRequest[] = [];
  const outbox: EngineReply[] = [];
  let events: Parameters<OpenPort>[0] | null = null;
  let opened = 0;
  let closed = 0;
  let host = createGeoHost((reply) => outbox.push(reply));
  const open: OpenPort = (e) => {
    events = e;
    opened += 1;
    host = createGeoHost((reply) => outbox.push(reply));
    return {
      remote: true,
      post: (request) => {
        const copy = structuredClone(request);
        inbox.push(copy);
        seen.push(copy);
      },
      close: () => {
        closed += 1;
      },
    };
  };
  return {
    open,
    seen,
    get opened() {
      return opened;
    },
    get closed() {
      return closed;
    },
    count: (type: EngineRequest["type"]) => seen.filter((r) => r.type === type).length,
    /** Handles everything received so far and delivers the answers. */
    work: () => {
      for (const request of inbox.splice(0)) host.receive(request);
      for (const reply of outbox.splice(0)) events?.onReply(structuredClone(reply));
    },
    crash: () => {
      inbox.length = 0;
      events?.onLost(new Error("crash"));
    },
  };
}

function setup() {
  const worker = manualWorker();
  const frames: (() => void)[] = [];
  const client = createGeoClient({
    openWorker: worker.open,
    requestFrame: (callback) => frames.push(callback),
  });
  let territories: TerritoryMap = {};
  const merge = (update: TerritoryUpdate) => {
    territories = { ...territories, ...update.changed };
  };
  return {
    worker,
    client,
    merge,
    get territories() {
      return territories;
    },
    set territories(next: TerritoryMap) {
      territories = next;
    },
    frame: () => {
      for (const callback of frames.splice(0)) callback();
    },
    claim: async (factionId: string, id: string) => {
      const pending = client.assignArea(territories, factionId, country(id));
      worker.work();
      merge(await pending);
    },
  };
}

const PAINT = { factionId: "red", radiusKm: 40, landOnly: false };

describe("GeoClient", () => {
  it("sends one tick at a time, at most one per frame, with everything queued meanwhile", async () => {
    const t = setup();
    const onUpdate = vi.fn(t.merge);
    const stroke = t.client.beginStroke({}, PAINT, onUpdate);
    stroke.extend([[5, 50]]);
    stroke.extend([[5.1, 50]]);
    expect(t.worker.count("paint")).toBe(1);
    t.worker.work();
    // Acknowledged, but still the same frame.
    stroke.extend([[5.2, 50], [5.3, 50]]);
    expect(t.worker.count("paint")).toBe(1);
    t.frame();
    expect(t.worker.count("paint")).toBe(2);
    // A new frame while a tick is under way does not start another.
    stroke.extend([[5.4, 50]]);
    t.frame();
    expect(t.worker.count("paint")).toBe(2);
    const paints = t.worker.seen.filter((r) => r.type === "paint");
    expect(paints.map((r) => r.points.length / 2)).toEqual([1, 3]);

    let done = false;
    const ended = stroke.end().then(() => {
      done = true;
    });
    await Promise.resolve();
    expect(done).toBe(false);
    t.worker.work();
    t.worker.work();
    await ended;
    expect(onUpdate).toHaveBeenCalledTimes(3);
    const reach = Math.max(...t.territories.red!.coordinates.flat(2).map(([lng = 0]) => lng));
    expect(reach).toBeGreaterThan(5.9);
  });

  it("uploads land once and afterwards only what changed elsewhere", async () => {
    const t = setup();
    await t.claim("red", "0:0");
    await t.claim("blue", "3:3");
    const beforeUndo = t.territories;
    await t.claim("red", "0:1");
    expect(t.worker.seen.flatMap((r) => (r.type === "assign" ? r.base : []))).toEqual([]);

    // Undo puts older objects back: only red differs from what the worker holds.
    t.territories = beforeUndo;
    await t.claim("red", "1:0");
    const last = t.worker.seen.findLast((r) => r.type === "assign");
    expect(last?.type === "assign" && last.base.map((b) => [b.id, b.trusted])).toEqual([["red", true]]);
    const expected = regionAreaKm2(toRegion(country("0:0"))) + regionAreaKm2(toRegion(country("1:0")));
    expect(regionAreaKm2(toRegion(t.territories.red))).toBeCloseTo(expected, 2);
  });

  it("keeps the same object for factions that did not change", async () => {
    const t = setup();
    await t.claim("red", "0:0");
    await t.claim("blue", "4:2");
    const { blue } = t.territories;
    await t.claim("red", "1:0");
    expect(t.territories.blue).toBe(blue);
  });

  it("builds a stroke on the one still finishing before it", async () => {
    const t = setup();
    const first = t.client.beginStroke({}, PAINT, t.merge);
    first.extend([[5, 50]]);
    const firstEnd = first.end();
    // Begun with land that does not include the first stroke yet.
    const second = t.client.beginStroke(t.territories, PAINT, t.merge);
    second.extend([[12, 50]]);
    const secondEnd = second.end();
    expect(t.worker.count("begin")).toBe(1);
    for (let i = 0; i < 6; i += 1) t.worker.work();
    await Promise.all([firstEnd, secondEnd]);
    expect(t.territories.red?.coordinates).toHaveLength(2);
  });

  it("finishes a stroke that never painted, and ignores points after the end", async () => {
    const t = setup();
    const onUpdate = vi.fn();
    const stroke = t.client.beginStroke({}, PAINT, onUpdate);
    const ended = stroke.end();
    stroke.extend([[5, 50]]);
    t.worker.work();
    await ended;
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it("carries on inline when the worker dies mid-stroke", async () => {
    const t = setup();
    t.client.setLand(world);
    const stroke = t.client.beginStroke({}, { ...PAINT, landOnly: true }, t.merge);
    stroke.extend([[5, 50]]);
    t.worker.work();
    stroke.extend([[7, 50]]);
    t.frame();
    t.worker.crash();
    stroke.extend([[9, 50]]);
    await stroke.end();
    const lngs = t.territories.red!.coordinates.flat(2).map(([lng = 0]) => lng);
    expect(Math.min(...lngs)).toBeLessThan(4.6);
    expect(Math.max(...lngs)).toBeGreaterThan(9.4);
    // Later work goes straight to the inline engine.
    t.merge(await t.client.assignArea(t.territories, "blue", country("5:0")));
    expect(t.territories.blue).toBeTruthy();
    expect(t.worker.opened).toBe(1);
  });

  it("falls back inline when no worker can be created", async () => {
    const client = createGeoClient({
      openWorker: () => {
        throw new Error("blocked");
      },
      requestFrame: (callback) => callback(),
    });
    let territories: TerritoryMap = {};
    const stroke = client.beginStroke({}, PAINT, (update) => {
      territories = { ...territories, ...update.changed };
    });
    stroke.extend([[5, 50]]);
    await stroke.end();
    expect(territories.red?.coordinates).toHaveLength(1);
  });

  it("survives a consumer that throws", async () => {
    vi.useFakeTimers();
    try {
      const t = setup();
      const stroke = t.client.beginStroke({}, PAINT, () => {
        throw new Error("consumer bug");
      });
      stroke.extend([[5, 50]]);
      const ended = stroke.end();
      t.worker.work();
      t.worker.work();
      await ended;
      expect(() => vi.runAllTimers()).toThrow("consumer bug");
    } finally {
      vi.useRealTimers();
    }
  });

  it("releases every caller on dispose", async () => {
    const t = setup();
    const stroke = t.client.beginStroke({}, PAINT, t.merge);
    stroke.extend([[5, 50]]);
    const claim = t.client.assignArea({}, "red", country("0:0"));
    const states = t.client.computeTransition({ red: country("0:0") }, { red: country("0:1") }, 3);
    t.client.dispose();
    await stroke.end();
    await expect(claim).rejects.toThrow("shut down");
    await expect(states).rejects.toThrow("shut down");
    await expect(t.client.assignArea({}, "red", country("0:0"))).rejects.toThrow("shut down");
    expect(t.worker.closed).toBe(2);
  });

  it("maps still factions in a transition back to the caller's objects", async () => {
    const t = setup();
    const from: TerritoryMap = { red: country("0:0"), blue: country("3:0"), gone: null };
    const to: TerritoryMap = { red: unionTerritory(country("0:0"), country("1:0")), blue: from.blue! };
    const pending = t.client.computeTransition(from, to, 4);
    t.worker.work();
    const states = await pending;
    expect(states).toHaveLength(4);
    for (const state of states) {
      expect(state.blue).toBe(from.blue);
      expect(state.gone).toBeNull();
    }
    const areas = states.map((s) => regionAreaKm2(toRegion(s.red)));
    expect(areas).toEqual([...areas].sort((a, b) => a - b));
    expect(await t.client.computeTransition(from, to, 0)).toEqual([]);
  });
});
