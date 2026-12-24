import { area as areaOf, booleanPointInPolygon, feature } from "@turf/turf";
import type { Position } from "geojson";
import { describe, expect, it } from "vitest";
import { computeTransition } from "../lib/frontMorph";
import { PaintEngine } from "../lib/geo/engine";
import { toRegion, toTerritory } from "../lib/geo/region";
import type { Territory, TerritoryMap } from "../types/war";

/* ---------------------------------------------------------------- shapes */

function box(w: number, s: number, e: number, n: number): Position[] {
  return [
    [w, s],
    [e, s],
    [e, n],
    [w, n],
    [w, s],
  ];
}

/** A box whose sides are split into many short, slightly wavy segments, like a real border. */
function coast(w: number, s: number, e: number, n: number, perSide = 24, wave = 0.12): Position[] {
  const corners = box(w, s, e, n);
  const ring: Position[] = [];
  for (let c = 0; c < 4; c++) {
    const a = corners[c]!;
    const b = corners[c + 1]!;
    for (let i = 0; i < perSide; i++) {
      const t = i / perSide;
      const bump = i === 0 ? 0 : wave * Math.sin(i * 1.7 + c);
      ring.push([
        a[0]! + (b[0]! - a[0]!) * t + (c % 2 ? bump : 0),
        a[1]! + (b[1]! - a[1]!) * t + (c % 2 ? 0 : bump),
      ]);
    }
  }
  ring.push(ring[0]!);
  return ring;
}

function land(...polygons: Position[][][]): NonNullable<Territory> {
  return { type: "MultiPolygon", coordinates: polygons };
}

/* ---------------------------------------------------------------- measures */

const km2 = (territory: Territory | undefined): number =>
  territory ? areaOf(feature(territory)) / 1e6 : 0;

const holds = (territory: Territory | undefined, x: number, y: number): boolean =>
  territory ? booleanPointInPolygon([x, y], territory) : false;

const ringsOf = (territory: Territory | undefined): Position[][] =>
  territory ? territory.coordinates.flat() : [];

/** Who holds a point through the whole film, both keyframes included. */
function history(film: TerritoryMap[], x: number, y: number): string[] {
  return film.map((state) => {
    const owners = Object.keys(state).filter((id) => holds(state[id], x, y));
    expect(owners.length, `overlap at ${x},${y}`).toBeLessThan(2);
    return owners[0] ?? "nobody";
  });
}

/** Every sampled point goes straight from its old owner to its new one: no overlap, no flicker. */
function expectCleanHandover(
  film: TerritoryMap[],
  [w, s, e, n]: [number, number, number, number],
  samples = 13,
): void {
  for (let i = 0; i < samples; i++) {
    for (let j = 0; j < samples; j++) {
      const x = w + ((i + 0.513) / samples) * (e - w);
      const y = s + ((j + 0.487) / samples) * (n - s);
      const owners = history(film, x, y);
      const switches = owners.filter((owner, k) => k > 0 && owner !== owners[k - 1]).length;
      expect(switches, `${x},${y}: ${owners.join(" ")}`).toBe(owners[0] === owners.at(-1) ? 0 : 1);
    }
  }
}

function expectWellFormed(states: TerritoryMap[]): void {
  for (const state of states) {
    for (const territory of Object.values(state)) {
      if (territory === null) continue;
      expect(territory.type).toBe("MultiPolygon");
      expect(territory.coordinates.length).toBeGreaterThan(0);
      for (const ring of ringsOf(territory)) {
        expect(ring.length).toBeGreaterThanOrEqual(4);
        expect(ring.at(-1)).toEqual(ring[0]);
        expect(ring.flat().every(Number.isFinite)).toBe(true);
      }
    }
  }
}

const film = (from: TerritoryMap, states: TerritoryMap[], to: TerritoryMap) => [from, ...states, to];

/* ---------------------------------------------------------------- tests */

describe("computeTransition: a simple conquest", () => {
  const from: TerritoryMap = { red: land([box(0, 0, 10, 10)]), blue: land([box(10, 0, 20, 10)]) };
  const to: TerritoryMap = { red: land([box(0, 0, 20, 10)]), blue: null };
  const states = computeTransition(from, to, 9);

  it("returns one state per step, without the ends", () => {
    expect(states).toHaveLength(9);
    expectWellFormed(states);
    expect(km2(states[0]!.red)).toBeGreaterThan(km2(from.red));
    expect(km2(states[8]!.red)).toBeLessThan(km2(to.red));
  });

  it("grows the winner steadily and shrinks the loser by exactly as much", () => {
    const total = km2(from.red) + km2(from.blue);
    let previous = km2(from.red);
    states.forEach((state, k) => {
      const red = km2(state.red);
      expect(red).toBeGreaterThan(previous);
      expect(red + km2(state.blue)).toBeCloseTo(total, -1);
      const share = (red - km2(from.red)) / km2(from.blue);
      expect(Math.abs(share - (k + 1) / 10)).toBeLessThan(0.12);
      previous = red;
    });
  });

  it("sweeps from the old border towards the far side", () => {
    expectCleanHandover(film(from, states, to), [0, 0, 20, 10]);
    expect(holds(states[1]!.red, 10.8, 5)).toBe(true);
    expect(holds(states[1]!.red, 18, 5)).toBe(false);
    expect(holds(states[7]!.red, 15, 5)).toBe(true);
    expect(holds(states[7]!.blue, 19.6, 5)).toBe(true);
  });

  it("leaves no seam where the old border was", () => {
    for (const state of states) {
      expect(state.red!.coordinates).toHaveLength(1);
      expect(state.red!.coordinates[0]).toHaveLength(1);
      const onOldBorder = ringsOf(state.red).flat().filter((p) => p[0] === 10 && p[1]! > 0 && p[1]! < 10);
      expect(onOldBorder).toEqual([]);
    }
  });

  it("draws the front as a fine curve rather than grid steps", () => {
    const outline = ringsOf(states[4]!.red)[0]!;
    const front = outline.filter((p) => p[0]! > 11 && p[1]! > 0.2 && p[1]! < 9.8);
    expect(front.length).toBeGreaterThan(40);
    for (let i = 2; i < front.length; i++) {
      const [a, b, c] = [front[i - 2]!, front[i - 1]!, front[i]!];
      const first = Math.atan2(b[1]! - a[1]!, b[0]! - a[0]!);
      const second = Math.atan2(c[1]! - b[1]!, c[0]! - b[0]!);
      const bend = Math.abs(Math.atan2(Math.sin(second - first), Math.cos(second - first)));
      expect(bend).toBeLessThan(0.35);
    }
  });

  it("keeps every other border exactly where it was", () => {
    for (const state of states) {
      const points = ringsOf(state.red).flat().map(String);
      expect(points).toContain("0,0");
      expect(points).toContain("0,10");
      for (const [x, y] of [...ringsOf(state.red), ...ringsOf(state.blue)].flat()) {
        expect(x! >= 0 && x! <= 20 && y! >= 0 && y! <= 10).toBe(true);
      }
    }
  });
});

describe("computeTransition: what stays the same", () => {
  const red = land([coast(0, 0, 10, 10)]);
  const blue = land([box(10, 0, 20, 10)]);

  it("hands back the same object for factions that do not change", () => {
    const green = land([box(40, 0, 50, 10)]);
    const copy = structuredClone(green);
    const states = computeTransition(
      { red: land([box(0, 0, 10, 10)]), blue, green, grey: null },
      { red: land([box(0, 0, 20, 10)]), blue: null, green: copy, grey: null },
      5,
    );
    for (const state of states) {
      expect(state.green).toBe(green);
      expect(state.grey).toBeNull();
    }
  });

  it("is instant for identical maps", () => {
    const states = computeTransition({ red, blue }, { red, blue }, 4);
    expect(states).toHaveLength(4);
    for (const state of states) {
      expect(state.red).toBe(red);
      expect(state.blue).toBe(blue);
    }
  });

  it("ignores a border redrawn from another starting vertex", () => {
    const ring = red.coordinates[0]![0]!;
    const turned = [...ring.slice(7), ...ring.slice(1, 8)];
    const states = computeTransition(
      { red, blue },
      { red: land([turned]), blue: land([box(10, 0, 18, 10)]) },
      3,
    );
    for (const state of states) expect(state.red).toBe(red);
  });

  it("reuses the coordinates of islands far from the fighting", () => {
    const island = [coast(-30, 0, -28, 2)];
    const states = computeTransition(
      { red: land([box(0, 0, 10, 10)], island), blue },
      { red: land([box(0, 0, 20, 10)], structuredClone(island)), blue: null },
      4,
    );
    for (const state of states) expect(state.red!.coordinates).toContain(island);
  });

  it("copes with odd step counts", () => {
    const to = { red: land([box(0, 0, 20, 10)]) };
    expect(computeTransition({ red }, to, 0)).toEqual([]);
    expect(computeTransition({ red }, to, -3)).toEqual([]);
    expect(computeTransition({ red }, to, Number.NaN)).toEqual([]);
    expect(computeTransition({ red }, to, 1)).toHaveLength(1);
    expect(computeTransition({}, {}, 3)).toEqual([{}, {}, {}]);
  });
});

describe("computeTransition: reaching a new front line", () => {
  it("arrives everywhere together, however deep the advance", () => {
    // Blue is pushed back 2 degrees in the south and 8 in the north.
    const from: TerritoryMap = { red: land([box(0, 0, 10, 10)]), blue: land([box(10, 0, 30, 10)]) };
    const line: Position[] = [[12, 0], [18, 10]];
    const to: TerritoryMap = {
      red: land([[[0, 0], ...[line[0]!, line[1]!], [0, 10], [0, 0]]]),
      blue: land([[line[0]!, [30, 0], [30, 10], line[1]!, line[0]!]]),
    };
    const states = computeTransition(from, to, 9);
    expectCleanHandover(film(from, states, to), [8, 0, 22, 10]);
    const halfway = states[4]!.red;
    expect(holds(halfway, 10.7, 1)).toBe(true);
    expect(holds(halfway, 12.1, 1)).toBe(false);
    expect(holds(halfway, 12.4, 9)).toBe(true);
    expect(holds(halfway, 16.4, 9)).toBe(false);
  });

  it("lets two conquerors meet at the line they agreed on", () => {
    const from: TerritoryMap = {
      red: land([box(0, 0, 10, 10)]),
      blue: land([box(10, 0, 20, 10)]),
      purple: land([box(20, 0, 30, 10)]),
    };
    const to: TerritoryMap = {
      red: land([box(0, 0, 14, 10)]),
      blue: null,
      purple: land([box(14, 0, 30, 10)]),
    };
    const states = computeTransition(from, to, 9);
    expectCleanHandover(film(from, states, to), [8, 0, 22, 10]);
    expect(holds(states[8]!.red, 13, 5)).toBe(true);
    expect(holds(states[8]!.purple, 15.2, 5)).toBe(true);
    expect(holds(states[4]!.blue, 14, 5)).toBe(true);
  });

  it("lets neighbours trade land in both directions at once", () => {
    const from: TerritoryMap = { red: land([box(0, 0, 10, 10)]), blue: land([box(10, 0, 20, 10)]) };
    const to: TerritoryMap = {
      red: land([[[0, 5], [15, 5], [15, 10], [0, 10], [0, 5]]]),
      blue: land([[[0, 0], [20, 0], [20, 10], [15, 10], [15, 5], [0, 5], [0, 0]]]),
    };
    const states = computeTransition(from, to, 9);
    expectWellFormed(states);
    expectCleanHandover(film(from, states, to), [0, 0, 20, 10]);
  });
});

describe("computeTransition: land without a shared border", () => {
  it("comes ashore at the nearest coast", () => {
    const from: TerritoryMap = { red: land([box(0, 0, 10, 10)]), blue: land([coast(12, 0, 24, 10)]) };
    const to: TerritoryMap = { red: land([box(0, 0, 10, 10)], [coast(12, 0, 24, 10)]), blue: null };
    const states = computeTransition(from, to, 9);
    expectCleanHandover(film(from, states, to), [11, -1, 25, 11]);
    expect(holds(states[1]!.red, 12.5, 5)).toBe(true);
    expect(holds(states[1]!.blue, 23, 5)).toBe(true);
    expect(holds(states[7]!.red, 18, 5)).toBe(true);
  });

  it("takes a small island as the front passes it on the mainland", () => {
    const island = [box(14, 10.4, 14.8, 11.2)];
    const from: TerritoryMap = {
      red: land([box(0, 0, 10, 10)]),
      blue: land([box(10, 0, 30, 10)], island),
    };
    const to: TerritoryMap = { red: land([box(0, 0, 30, 10)], island), blue: null };
    const states = computeTransition(from, to, 19);
    const owners = history(film(from, states, to), 14.4, 10.8);
    const fell = owners.indexOf("red") / 20;
    expect(fell).toBeGreaterThan(0.1);
    expect(fell).toBeLessThan(0.6);
    expect(owners.lastIndexOf("blue")).toBe(owners.indexOf("red") - 1);
  });

  it("grows a new nation from the middle outwards", () => {
    const from: TerritoryMap = { blue: land([box(0, 0, 30, 20)]) };
    const to: TerritoryMap = {
      blue: land([box(0, 0, 30, 20), box(10, 5, 20, 15).reverse()]),
      green: land([box(10, 5, 20, 15)]),
    };
    const states = computeTransition(from, to, 9);
    expectWellFormed(states);
    expectCleanHandover(film(from, states, to), [8, 3, 22, 17]);
    expect(holds(states[2]!.green, 15, 10)).toBe(true);
    expect(holds(states[2]!.green, 10.5, 5.5)).toBe(false);
  });

  it("crosses the antimeridian without a second front", () => {
    const east = [box(-180, 60, -175, 66)];
    const from: TerritoryMap = {
      red: land([box(140, 60, 160, 66)]),
      blue: land([box(160, 60, 180, 66)], east),
    };
    const to: TerritoryMap = { red: land([box(140, 60, 180, 66)], east), blue: null };
    const states = computeTransition(from, to, 9);
    expectWellFormed(states);
    expect(holds(states[4]!.red, 163, 63)).toBe(true);
    expect(holds(states[4]!.blue, -177, 63)).toBe(true);
  });
});

describe("computeTransition: pace", () => {
  const STEPS = 19;
  /** Red in the west, blue in the middle, purple in the east, nobody to the south. */
  const border: Position[] = Array.from({ length: 45 }, (_, i) => [
    14 + 0.12 * Math.sin(i * 1.7),
    45 + i / 4,
  ]);
  const start: TerritoryMap = {
    red: land([[[0, 45], ...border, [0, 56], [0, 45]]]),
    blue: land([[...border, [24, 56], [24, 45], border[0]!].reverse()]),
    purple: land([box(24, 45, 34, 56)]),
  };

  interface BrushStroke {
    km: number;
    path: [number, number][];
    by?: string;
  }

  /** What the editor produces for these strokes: the real paint engine, fed a dragged pointer. */
  function paint(from: TerritoryMap, strokes: BrushStroke[]): TerritoryMap {
    const engine = new PaintEngine();
    for (const [id, territory] of Object.entries(from)) engine.setTerritory(id, toRegion(territory));
    for (const { km, path, by = "red" } of strokes) {
      engine.beginStroke({ factionId: by, radiusKm: km, landOnly: false });
      path.forEach((point, i) => {
        const previous = path[i - 1] ?? point;
        for (let t = 0.25; t <= 1; t += 0.25) {
          engine.paint([
            [previous[0] + (point[0] - previous[0]) * t, previous[1] + (point[1] - previous[1]) * t],
          ]);
        }
      });
      engine.endStroke();
    }
    return Object.fromEntries(
      Object.keys(from).map((id) => [id, toTerritory(engine.territory(id))]),
    );
  }

  /** Red's new land within a longitude and latitude window, as polygons. */
  const inWindow = (territory: Territory | undefined, [w, s, e, n]: number[]): Territory => {
    const coordinates = (territory?.coordinates ?? []).filter((polygon) =>
      polygon[0]!.every((p) => p[0]! >= w! && p[0]! <= e! && p[1]! >= s! && p[1]! <= n!),
    );
    return coordinates.length > 0 ? { type: "MultiPolygon", coordinates } : null;
  };

  /** Share of the land won by each twentieth of the transition. */
  function curve(sequence: TerritoryMap[], window?: number[]): number[] {
    const sizes = sequence.map(({ red }) => km2(window ? inWindow(red, window) : red));
    const first = sizes[0]!;
    return sizes.map((size) => (size - first) / (sizes.at(-1)! - first));
  }

  function expectEvenPace(shares: number[]): void {
    const printed = shares.map((share) => Math.round(share * 100)).join(" ");
    const between = (step: number, low: number, high: number) => {
      expect(shares[step], printed).toBeGreaterThan(low);
      expect(shares[step], printed).toBeLessThan(high);
    };
    between(1, 0.01, 0.16);
    between(5, 0.1, 0.35);
    between(10, 0.3, 0.7);
    between(15, 0.65, 0.92);
    between(19, 0.85, 0.999);
    // Never a pause and never a lurch along the way.
    for (let k = 1; k < shares.length; k++) {
      const gain = shares[k]! - shares[k - 1]!;
      expect(gain, printed).toBeGreaterThan(0.004);
      expect(gain, printed).toBeLessThan(0.16);
    }
  }

  const strokes: Record<string, BrushStroke[]> = {
    "a stroke that starts just inside enemy land": [
      { km: 60, path: [[15.2, 53], [16.6, 51.6], [18, 52.6], [19.6, 51]] },
    ],
    "a long thin stroke from the border": [{ km: 20, path: [[13.9, 50], [17, 50.4], [21, 49.8]] }],
    "a long thin stroke that touches nothing": [{ km: 20, path: [[16, 50], [19, 50.4], [22, 49.8]] }],
    "a stroke with a sharp turn": [{ km: 40, path: [[15.5, 53], [19, 53], [19.4, 49.5]] }],
    "a stroke along the border without touching it": [{ km: 30, path: [[15, 54], [15.1, 50], [15, 47]] }],
    "a wide push along the front": [{ km: 70, path: [[14, 54], [14.2, 51], [14, 48]] }],
    "a wide push with a deep thrust": [
      { km: 70, path: [[14, 54], [14.2, 51], [14, 48]] },
      { km: 25, path: [[14.5, 51], [18, 51.2], [21, 51]] },
    ],
    "a stroke across two enemies and open ground": [{ km: 80, path: [[13.5, 47], [23, 46], [26, 44]] }],
    "the largest brush, once": [{ km: 250, path: [[19, 50.5]] }],
    "the largest brush, on the border": [{ km: 250, path: [[14, 50.5]] }],
    "a small nibble at the border": [{ km: 12, path: [[14, 50]] }],
    "a small nibble in the rear": [{ km: 12, path: [[18, 50]] }],
  };

  for (const [name, list] of Object.entries(strokes)) {
    it(`is even for ${name}`, () => {
      const to = paint(start, list);
      const states = computeTransition(start, to, STEPS);
      expectWellFormed(states);
      expectEvenPace(curve(film(start, states, to)));
    });
  }

  it("moves every separate stroke of a keyframe from start to finish", () => {
    const to = paint(start, [
      { km: 40, path: [[16, 54], [18, 54.2]] },
      { km: 110, path: [[18, 50], [20.5, 50.4]] },
      { km: 12, path: [[16, 47]] },
    ]);
    const sequence = film(start, computeTransition(start, to, STEPS), to);
    expectEvenPace(curve(sequence, [14.5, 53, 23.9, 55.9]));
    expectEvenPace(curve(sequence, [14.5, 48, 23.9, 52.5]));
    expectEvenPace(curve(sequence, [14.5, 46, 23.9, 47.9]));
  });

  it("flows along a detached stroke from the end nearest to home", () => {
    const to = paint(start, [{ km: 40, path: [[15.5, 53], [21, 53], [21, 48], [17, 48.3]] }]);
    const states = computeTransition(start, to, STEPS);
    expectCleanHandover(film(start, states, to), [14, 46, 24, 55]);
    for (const { red } of states) {
      // One front, never a second one opening farther along.
      expect(inWindow(red, [14.5, 45, 24, 56])?.coordinates).toHaveLength(1);
    }
    const reached = [[15.5, 53], [18, 53], [21, 52.5], [21, 50], [19, 48.15]].map(([x, y]) =>
      states.findIndex(({ red }) => holds(red, x!, y!)),
    );
    expect(reached[0]).toBeGreaterThanOrEqual(0);
    for (let i = 1; i < reached.length; i++) expect(reached[i]).toBeGreaterThan(reached[i - 1]!);
  });

  it("is even when land falls to nobody", () => {
    const from: TerritoryMap = { red: land([box(0, 45, 14, 56)]) };
    const engine = new PaintEngine();
    engine.setTerritory("red", toRegion(from.red));
    engine.beginStroke({ factionId: null, radiusKm: 60, landOnly: false });
    engine.paint([[4, 50], [9, 51]]);
    engine.endStroke();
    const to: TerritoryMap = { red: toTerritory(engine.territory("red")) };
    expectEvenPace(curve(film(from, computeTransition(from, to, STEPS), to)));
  });
});

describe("computeTransition: neutral land", () => {
  it("advances into land nobody holds, with missing keys meaning no land", () => {
    const from: TerritoryMap = { red: land([box(0, 0, 10, 10)]) };
    const to: TerritoryMap = { red: land([box(0, 0, 20, 10)]), blue: land([box(50, 0, 55, 5)]) };
    const states = computeTransition(from, to, 9);
    expectWellFormed(states);
    expectCleanHandover(film(from, states, to), [0, 0, 20, 10]);
    expect(holds(states[2]!.red, 11, 5)).toBe(true);
    expect(holds(states[2]!.red, 18, 5)).toBe(false);
  });

  it("falls back towards the land it keeps", () => {
    const from: TerritoryMap = { red: land([box(0, 0, 20, 10)]) };
    const to: TerritoryMap = { red: land([box(0, 0, 10, 10)]) };
    const states = computeTransition(from, to, 9);
    expectCleanHandover(film(from, states, to), [0, 0, 20, 10]);
    expect(holds(states[2]!.red, 11, 5)).toBe(true);
    expect(holds(states[2]!.red, 19.5, 5)).toBe(false);
  });

  it("fades out a faction that loses everything", () => {
    const states = computeTransition({ red: land([coast(0, 0, 10, 10)]) }, { red: null }, 9);
    expectWellFormed(states);
    const sizes = states.map((state) => km2(state.red));
    expect(sizes.every((size, k) => k === 0 || size < sizes[k - 1]!)).toBe(true);
    expect(sizes[8]).toBeGreaterThan(0);
  });
});

describe("computeTransition: awkward geometry", () => {
  it("flows around an enclave that stays put", () => {
    const enclave = box(14, 4, 16, 6);
    const hole = [...enclave].reverse();
    const swiss = land([enclave]);
    const from: TerritoryMap = {
      red: land([box(0, 0, 10, 10)]),
      blue: land([box(10, 0, 20, 10), hole]),
      swiss,
    };
    const to: TerritoryMap = { red: land([box(0, 0, 20, 10), hole]), blue: null, swiss };
    const states = computeTransition(from, to, 9);
    expectWellFormed(states);
    expectCleanHandover(film(from, states, to), [0, 0, 20, 10]);
    for (const state of states) expect(state.swiss).toBe(swiss);
    const last = states[8]!.red!.coordinates;
    expect(last.some((polygon) => polygon.length === 2)).toBe(true);
  });

  it("matches borders whose vertices do not line up", () => {
    // Blue's side of the shared border has vertices red's side lacks, off by rounding.
    const from: TerritoryMap = {
      red: land([box(0, 0, 10, 10)]),
      blue: land([[[10, 0], [20, 0], [20, 10], [10, 10], [10.0000004, 6.1], [9.9999997, 3.3], [10, 0]]]),
    };
    const states = computeTransition(from, { red: land([box(0, 0, 20, 10)]), blue: null }, 5);
    for (const state of states) {
      expect(state.red!.coordinates).toHaveLength(1);
      expect(state.red!.coordinates[0]).toHaveLength(1);
    }
  });

  it("advances from land stored as separate touching pieces", () => {
    const west = [box(0, 0, 10, 10)];
    const from: TerritoryMap = { red: land(west), blue: land([box(10, 0, 20, 10)]) };
    const to: TerritoryMap = { red: land(west, [box(10, 0, 20, 10)]), blue: null };
    const states = computeTransition(from, to, 9);
    expect(holds(states[2]!.red, 11, 5)).toBe(true);
    expect(holds(states[2]!.red, 19, 5)).toBe(false);
    expect(states[2]!.red!.coordinates).toHaveLength(1);
  });

  it("keeps rings simple when pieces meet at a single point", () => {
    const from: TerritoryMap = { red: land([box(0, 0, 5, 5)], [box(5, 5, 10, 10)]) };
    const to: TerritoryMap = { red: land([box(0, 0, 5, 5)], [box(5, 5, 14, 10)]) };
    for (const { red } of computeTransition(from, to, 4)) {
      expect(red!.coordinates).toHaveLength(2);
      for (const ring of ringsOf(red)) {
        const points = ring.slice(1).map(String);
        expect(new Set(points).size).toBe(points.length);
      }
    }
  });

  it("never throws on overlapping, empty or broken input", () => {
    const nothing: Territory = { type: "MultiPolygon", coordinates: [] };
    const bowtie = land([[[0, 0], [10, 10], [10, 0], [0, 10], [0, 0]]]);
    const speck = land([[[0, 0], [0, 0], [0, 0], [0, 0]]]);
    const broken = land([[[0, 0], [Number.NaN, 4], [6, 6], [0, 0]]]);
    const shapes: Territory[] = [null, nothing, bowtie, speck, broken, land([box(2, 2, 12, 12)]), land([[]]), land([])];
    for (const a of shapes) {
      for (const b of shapes) {
        const states = computeTransition(
          { red: a, blue: land([box(0, 0, 8, 8)]) },
          { red: b, blue: land([box(4, 0, 15, 8)]) },
          3,
        );
        expect(states).toHaveLength(3);
        for (const state of states) expect(Object.keys(state).sort()).toEqual(["blue", "red"]);
      }
    }
  }, 30_000);

  it("handles detailed borders quickly", () => {
    const from: TerritoryMap = {
      red: land([coast(0, 0, 40, 40, 2500, 0.02)]),
      blue: land([coast(41, 0, 80, 40, 2500, 0.02)]),
    };
    const to: TerritoryMap = {
      red: land([coast(0, 0, 40, 40, 2500, 0.02)], [coast(41, 0, 60, 40, 1200, 0.02)]),
      blue: land([coast(60.1, 0, 80, 40, 1200, 0.02)]),
    };
    const started = performance.now();
    expect(computeTransition(from, to, 20)).toHaveLength(20);
    expect(performance.now() - started).toBeLessThan(5000);
  });
});
