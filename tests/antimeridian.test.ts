import type { Position } from "geojson";
import { describe, expect, it } from "vitest";
import { windingOf, wrapPolygon } from "@/lib/antimeridian";

const box = (west: number, south: number, east: number, north: number): Position[] => [
  [west, south], [east, south], [east, north], [west, north], [west, south],
];
const hole = (...sides: [number, number, number, number]) => box(...sides).toReversed();

/** Square degrees; holes count as negative because they run the other way. */
const areaOf = (polygons: Position[][][]) =>
  polygons.flat().reduce((sum, ring) => sum + windingOf(ring) / 2, 0);
const spanOf = (rings: Position[][]) => {
  const lngs = rings.flat().map(([lng = NaN]) => lng);
  return [Math.min(...lngs), Math.max(...lngs)];
};

/** Everything a cut must keep true, whatever the shape. */
function check(source: Position[][], result: Position[][][]): void {
  expect(areaOf(result)).toBeCloseTo(areaOf([source]), 6);
  for (const rings of result) {
    const [west = NaN, east = NaN] = spanOf(rings);
    expect(west).toBeGreaterThanOrEqual(-180);
    expect(east).toBeLessThanOrEqual(180);
    rings.forEach((ring, i) => {
      expect(ring[0]).toEqual(ring.at(-1));
      expect(windingOf(ring) > 0).toBe(i === 0);
    });
  }
}

describe("wrapPolygon", () => {
  it("returns polygons inside the map untouched", () => {
    const inside = [box(-180, 0, 180, 10)];
    expect(wrapPolygon(inside)).toEqual([inside]);
    expect(wrapPolygon(inside)[0]).toBe(inside);
  });

  it("moves land that lies a whole world away", () => {
    expect(wrapPolygon([box(185, 0, 190, 5)])).toEqual([[box(-175, 0, -170, 5)]]);
    expect(wrapPolygon([box(-200, 0, -190, 5)])).toEqual([[box(160, 0, 170, 5)]]);
  });

  it.each([
    ["across the eastern edge", 170, 195],
    ["across the western edge", -195, -170],
  ])("cuts land %s", (_name, west, east) => {
    const source = [box(west, 50, east, 60)];
    const result = wrapPolygon(source);
    expect(result).toHaveLength(2);
    check(source, result);
    expect(result.map(spanOf).flat().filter((lng) => Math.abs(lng) === 180)).toHaveLength(2);
  });

  it("keeps the arms of a comb apart, and their holes with them", () => {
    // Opens to the east: a spine at 170..175 with three arms reaching past 180.
    const comb: Position[] = [
      [170, 0], [190, 0], [190, 4], [175, 4], [175, 8], [188, 8], [188, 12], [175, 12],
      [175, 16], [186, 16], [186, 20], [170, 20], [170, 0],
    ];
    const source = [comb, hole(183, 9, 185, 11), hole(171, 1, 173, 3)];
    const result = wrapPolygon(source);
    check(source, result);
    expect(result).toHaveLength(4);
    expect(result.map((rings) => rings.length).sort()).toEqual([1, 1, 2, 2]);
  });

  it("opens a hole that lies on the edge", () => {
    const source = [box(170, 0, 190, 20), hole(178, 8, 182, 12)];
    const result = wrapPolygon(source);
    check(source, result);
    expect(result.map((rings) => rings.length)).toEqual([1, 1]);
  });

  it("copes with a border that touches or follows the edge", () => {
    const touching: Position[] = [[170, 0], [180, 5], [190, 0], [190, 10], [170, 10], [170, 0]];
    check([touching], wrapPolygon([touching]));
    const following: Position[] = [
      [170, 0], [180, 0], [180, 5], [190, 5], [190, 10], [170, 10], [170, 0],
    ];
    check([following], wrapPolygon([following]));
  });

  it("folds land wider than a world onto the map", () => {
    const source = [box(-300, 10, -100, 20)];
    check(source, wrapPolygon(source));
  });

  it("keeps the area of jagged shapes", () => {
    let seed = 7;
    const random = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let n = 0; n < 200; n++) {
      const count = 5 + Math.floor(random() * 40);
      const ring: Position[] = Array.from({ length: count }, (_, i) => {
        const angle = (i / count) * 2 * Math.PI;
        const reach = 2 + random() * 14;
        return [182 + reach * Math.cos(angle), 30 + reach * Math.sin(angle)];
      });
      ring.push([...(ring[0] ?? [])]);
      check([ring], wrapPolygon([ring]));
    }
  });
});
