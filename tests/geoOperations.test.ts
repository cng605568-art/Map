import { area, booleanPointInPolygon, circle, destination, point } from "@turf/turf";
import type { MultiPolygon, Polygon, Position } from "geojson";
import { describe, expect, it } from "vitest";
import {
  areaKm2,
  assignCountry,
  brushCircle,
  combineTerritory,
  frontlineAngleAt,
  frontlineSidesAt,
  intersectTerritory,
  normalizeTerritory,
  subtractTerritory,
  sweptBrush,
  unionTerritory,
} from "@/lib/geoOperations";
import type { TerritoryMap } from "@/types/war";

function box(west: number, south: number, east: number, north: number): Polygon {
  return {
    type: "Polygon",
    coordinates: [[[west, south], [east, south], [east, north], [west, north], [west, south]]],
  };
}

function multi(...polygons: Polygon[]): MultiPolygon {
  return { type: "MultiPolygon", coordinates: polygons.map((p) => p.coordinates) };
}

/** Land on one side of a line given as positions: closed off by a far-away box edge. */
function landBeside(border: Position[], far: Position[]): MultiPolygon {
  return { type: "MultiPolygon", coordinates: [[[...border, ...far, border[0]!]]] };
}

describe("normalizeTerritory", () => {
  it("turns every polygonal input into a MultiPolygon", () => {
    const polygon = box(0, 0, 1, 1);
    const expected = multi(polygon);
    expect(normalizeTerritory(polygon)).toEqual(expected);
    expect(normalizeTerritory(expected)).toEqual(expected);
    expect(normalizeTerritory({ type: "Feature", properties: {}, geometry: polygon })).toEqual(expected);
  });

  it("returns null when there is no land", () => {
    expect(normalizeTerritory(null)).toBeNull();
    expect(normalizeTerritory(undefined)).toBeNull();
    expect(normalizeTerritory({ type: "MultiPolygon", coordinates: [] })).toBeNull();
  });

  it("drops degenerate rings and sliver holes but keeps the land around them", () => {
    const sliver: Position[] = [[0.2, 0.2], [0.8, 0.2], [0.8, 0.2000000001], [0.2, 0.2]];
    const spike: Position[] = [[3, 3], [4, 4], [3, 3]];
    const result = normalizeTerritory({
      type: "MultiPolygon",
      coordinates: [[box(0, 0, 1, 1).coordinates[0]!, sliver], [spike]],
    });
    expect(result?.coordinates).toHaveLength(1);
    expect(result?.coordinates[0]).toHaveLength(1);
  });
});

describe("boolean operations", () => {
  const a = box(0, 0, 2, 2);
  const b = box(1, 0, 3, 2);

  it("satisfies |A∪B| = |A| + |B| - |A∩B|", () => {
    const both = areaKm2(unionTerritory(a, b));
    const shared = areaKm2(intersectTerritory(a, b));
    expect(both + shared).toBeCloseTo(areaKm2(a) + areaKm2(b), 3);
    expect(areaKm2(subtractTerritory(a, b))).toBeCloseTo(areaKm2(a) - shared, 3);
  });

  it("reports total annexation as null", () => {
    expect(subtractTerritory(a, box(-1, -1, 4, 4))).toBeNull();
    expect(intersectTerritory(a, box(10, 10, 11, 11))).toBeNull();
  });

  it("treats null as empty land", () => {
    expect(unionTerritory(null, a)).toEqual(multi(a));
    expect(subtractTerritory(null, a)).toBeNull();
    expect(subtractTerritory(a, null)).toEqual(multi(a));
    expect(combineTerritory(a, null, "intersection")).toBeNull();
  });

  it("cuts holes", () => {
    const ring = subtractTerritory(box(0, 0, 3, 3), box(1, 1, 2, 2));
    expect(ring?.coordinates).toHaveLength(1);
    expect(ring?.coordinates[0]).toHaveLength(2);
  });
});

describe("assignCountry", () => {
  const territories: TerritoryMap = {
    red: multi(box(0, 0, 2, 2)),
    blue: multi(box(2, 0, 4, 2)),
    far: multi(box(20, 0, 22, 2)),
  };

  it("moves land from its owners to the receiver and leaves the rest untouched", () => {
    const country = box(1, 0, 3, 2);
    const next = assignCountry(territories, "red", country);
    expect(areaKm2(next.red)).toBeCloseTo(areaKm2(box(0, 0, 3, 2)), 3);
    expect(areaKm2(next.blue)).toBeCloseTo(areaKm2(box(3, 0, 4, 2)), 3);
    expect(next.far).toBe(territories.far);
  });

  it("gives land back to nobody when the receiver is null", () => {
    const next = assignCountry(territories, null, box(2, 0, 4, 2));
    expect(next.blue).toBeNull();
    // Only the border is shared, so nothing was taken.
    expect(next.red).toBe(territories.red);
  });
});

describe("brush shapes", () => {
  it("matches a geodesic circle", () => {
    const brush = brushCircle([15, 50], 60, 48);
    expect(area(brush)).toBeCloseTo(area(circle([15, 50], 60, { steps: 48 })), -3);
  });

  it("splits at the antimeridian without losing area", () => {
    const brush = brushCircle([179.8, 66], 120);
    expect(brush.geometry.coordinates).toHaveLength(2);
    for (const [ring] of brush.geometry.coordinates) {
      for (const [lng = 999] of ring!) expect(Math.abs(lng)).toBeLessThanOrEqual(180);
    }
    const plain = brushCircle([0, 66], 120);
    expect(area(brush) / area(plain)).toBeCloseTo(1, 3);
  });

  it("stays on the map next to the poles", () => {
    const [ring] = brushCircle([10, 84.5], 250).geometry.coordinates[0]!;
    for (const [, lat = 99] of ring!) expect(lat).toBeLessThanOrEqual(85);
  });

  it("covers every position between two pointer samples", () => {
    const from: Position = [5, 45];
    const to: Position = [25, 58];
    const swept = sweptBrush(from, to, 40);
    const mercator = (lat: number) => Math.asinh(Math.tan((lat * Math.PI) / 180));
    const y0 = mercator(from[1]!);
    const y1 = mercator(to[1]!);
    for (let i = 0; i <= 50; i += 1) {
      const t = i / 50;
      const lat = (Math.atan(Math.sinh(y0 + (y1 - y0) * t)) * 180) / Math.PI;
      const centre = point([from[0]! + (to[0]! - from[0]!) * t, lat]);
      expect(booleanPointInPolygon(centre, swept)).toBe(true);
      // Nearly the full width of the brush on either side as well.
      for (const bearing of [-45, 135]) {
        expect(booleanPointInPolygon(destination(centre, 38, bearing), swept)).toBe(true);
      }
    }
  });
});

describe("frontlines", () => {
  // Red to the west and blue to the east of a front running from (9, 49) up to (11, 51).
  const front: Position[] = [[9, 49], [10, 50.01], [11, 51]];
  const diagonal: TerritoryMap = {
    red: landBeside(front, [[5, 51], [5, 49]]),
    blue: landBeside([...front].reverse(), [[15, 49], [15, 51]]),
  };

  it("follows a front that climbs to the right with a negative CSS angle", () => {
    const angle = frontlineAngleAt(diagonal, [10.05, 50], 60);
    // One degree of latitude is taller than one of longitude on the map: about 57 degrees.
    expect(angle).toBeLessThan(-50);
    expect(angle).toBeGreaterThan(-64);
  });

  it("names the factions on the correct sides", () => {
    const sides = frontlineSidesAt(diagonal, [10.3, 50], 80);
    expect(sides).toMatchObject({ left: "red", right: "blue" });
    // Blue lies down and to the right on screen.
    expect(sides!.normal[0]).toBeGreaterThan(0);
    expect(sides!.normal[1]).toBeGreaterThan(0);
    expect(Math.hypot(...sides!.normal)).toBeCloseTo(1, 9);
    expect(sides!.nearest[0]).toBeGreaterThan(9.9);
    expect(sides!.nearest[0]).toBeLessThan(10.4);
  });

  it("puts `right` below a horizontal front", () => {
    const flat: TerritoryMap = { north: multi(box(0, 10, 10, 15)), south: multi(box(0, 5, 10, 10)) };
    const sides = frontlineSidesAt(flat, [5, 10.05], 100)!;
    expect(sides.angle).toBeCloseTo(0, 5);
    expect(sides).toMatchObject({ left: "north", right: "south" });
    expect(sides.normal[1]).toBeCloseTo(1, 5);
  });

  it("prefers a contested border over a closer neutral one", () => {
    const land: TerritoryMap = { red: multi(box(0, 0, 2, 4)), blue: multi(box(2, 0, 4, 4)) };
    // 11 km from the south coast, 55 km from the front.
    const sides = frontlineSidesAt(land, [1.5, 0.1], 80)!;
    expect(Math.abs(sides.angle)).toBeCloseTo(90, 3);
    expect(sides).toMatchObject({ left: "red", right: "blue" });
    // With the front out of reach the coast will do, and its other side is nobody's.
    const coast = frontlineSidesAt(land, [1, 0.1], 40)!;
    expect(coast.angle).toBeCloseTo(0, 5);
    expect(coast).toMatchObject({ left: "red", right: null });
  });

  it("sees through a ragged border", () => {
    const ragged: Position[] = [];
    for (let i = 0; i <= 200; i += 1) {
      ragged.push([10 + ((i * 7919) % 13) / 60 - 0.1, 45 + i * 0.02]);
    }
    const land: TerritoryMap = {
      red: landBeside(ragged, [[5, 49], [5, 45]]),
      blue: landBeside([...ragged].reverse(), [[15, 45], [15, 49]]),
    };
    for (let lat = 46; lat < 48; lat += 0.13) {
      const angle = frontlineAngleAt(land, [10.1, lat], 120)!;
      expect(Math.abs(angle)).toBeGreaterThan(80);
    }
  });

  it("returns null when no front is near", () => {
    expect(frontlineAngleAt(diagonal, [40, 10], 100)).toBeNull();
    expect(frontlineSidesAt({}, [0, 0], 500)).toBeNull();
    expect(frontlineSidesAt({ red: null }, [0, 0], 500)).toBeNull();
    // A ring crossing the far side of the globe must not wrap round to here.
    expect(frontlineSidesAt({ red: multi(box(149, 40, 151, 60)) }, [-30, 50], 500)).toBeNull();
  });

  it("works across the antimeridian and ignores the cut along it", () => {
    const land: TerritoryMap = {
      red: multi(box(170, 60, 180, 65), box(-180, 60, -175, 65)),
    };
    expect(frontlineSidesAt(land, [179.9, 62.5], 100)).toBeNull();
    const south = frontlineSidesAt(land, [-179.9, 59.9], 100)!;
    expect(south.angle).toBeCloseTo(0, 3);
    expect(south).toMatchObject({ left: "red", right: null });
  });
});
