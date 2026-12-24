import type { MultiPolygon } from "geojson";
import { describe, expect, it } from "vitest";
import {
  formatSceneDate,
  interpolateCamera,
  interpolateCasualties,
  interpolateDate,
  interpolateMarkers,
  interpolateScene,
  parseSceneDate,
} from "@/lib/interpolate";
import type { BattleStamp, CameraPose, Scene, TroopMarker } from "@/types/war";

const utcDay = (year: number, month: number, day: number) =>
  Date.UTC(year, month - 1, day) / 86_400_000;

function troop(id: string, patch: Partial<TroopMarker> = {}): TroopMarker {
  return { id, factionId: "red", position: [10, 50], value: 1000, rotation: 0, scale: 1, ...patch };
}

function stamp(id: string, patch: Partial<BattleStamp> = {}): BattleStamp {
  return { id, kind: "explosion", position: [10, 50], rotation: 0, scale: 1, ...patch };
}

function scene(patch: Partial<Scene> = {}): Scene {
  return {
    date: "Sep 1, 1939",
    territories: {},
    casualties: { red: 0 },
    allies: {},
    troops: [],
    stamps: [],
    pip: null,
    ...patch,
  };
}

describe("parseSceneDate", () => {
  it.each([
    "Nov 18, 1939",
    "November 18, 1939",
    "Nov. 18, 1939",
    "NOV 18 1939",
    "November 18th, 1939",
    "18 Nov 1939",
    "18th November 1939",
    "1939-11-18",
    "1939/11/18",
    "18.11.1939",
    "  Nov 18, 1939  ",
    "Nov 18, 1939 AD",
  ])("reads %s", (text) => {
    expect(parseSceneDate(text)).toBe(utcDay(1939, 11, 18));
  });

  it("reads month and year precision", () => {
    expect(parseSceneDate("November 1939")).toBe(utcDay(1939, 11, 1));
    expect(parseSceneDate("1939-11")).toBe(utcDay(1939, 11, 1));
    expect(parseSceneDate("1939")).toBe(utcDay(1939, 1, 1));
    expect(parseSceneDate("Sept 1939")).toBe(utcDay(1939, 9, 1));
    expect(parseSceneDate("476")).toBe(utcDay(476, 1, 1));
  });

  it.each([
    "",
    "Day 4",
    "Autumn 1939",
    "218 BC",
    "Mar 15, 44 BC",
    "Mar 15, 44",
    "99",
    "099",
    "Feb 31, 1940",
    "Nov 0, 1939",
    "1939-13-01",
    "11/18/1939",
    "Ma 3, 1939",
    "Foo 3, 1939",
    "12345",
  ])("refuses %j", (text) => {
    expect(parseSceneDate(text)).toBeNull();
  });

  it("knows leap years", () => {
    expect(parseSceneDate("Feb 29, 1940")).not.toBeNull();
    expect(parseSceneDate("Feb 29, 1939")).toBeNull();
  });
});

describe("formatSceneDate", () => {
  it.each([
    ["Nov 18, 1939", "Sep 5, 1941"],
    ["November 18, 1939", "September 5, 1941"],
    ["18 Nov 1939", "5 Sep 1941"],
    ["08 Nov 1939", "05 Sep 1941"],
    ["NOV 18, 1939", "SEP 5, 1941"],
    ["Sept 18, 1939", "Sept 5, 1941"],
    ["18th November 1939", "5th September 1941"],
    ["1939-11-18", "1941-09-05"],
    ["1939-1-8", "1941-9-5"],
    ["18.11.1939", "05.09.1941"],
    ["November 1939", "September 1941"],
    ["1939", "1941"],
    ["not a date", "Sep 5, 1941"],
  ])("follows %s", (sample, expected) => {
    expect(formatSceneDate(utcDay(1941, 9, 5), sample)).toBe(expected);
  });

  it("picks the right ordinal", () => {
    const format = (day: number) => formatSceneDate(utcDay(1939, 10, day), "Nov 18th, 1939");
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 30].map(format)).toEqual([
      "Oct 1st, 1939",
      "Oct 2nd, 1939",
      "Oct 3rd, 1939",
      "Oct 4th, 1939",
      "Oct 11th, 1939",
      "Oct 12th, 1939",
      "Oct 13th, 1939",
      "Oct 21st, 1939",
      "Oct 22nd, 1939",
      "Oct 23rd, 1939",
      "Oct 30th, 1939",
    ]);
  });

  it("round-trips", () => {
    for (const text of ["Nov 18, 1939", "1 May 1940", "1812-06-24", "July 1863"]) {
      expect(formatSceneDate(parseSceneDate(text) ?? 0, text)).toBe(text);
    }
  });
});

describe("interpolateDate", () => {
  it("rolls day by day and lands on the exact text", () => {
    const at = (t: number) => interpolateDate("Aug 30, 1939", "Sep 3, 1939", t);
    expect([0, 0.25, 0.5, 0.75, 1].map(at)).toEqual([
      "Aug 30, 1939",
      "Aug 31, 1939",
      "Sep 1, 1939",
      "Sep 2, 1939",
      "Sep 3, 1939",
    ]);
  });

  it("runs backwards too", () => {
    expect(interpolateDate("Sep 3, 1939", "Aug 30, 1939", 0.5)).toBe("Sep 1, 1939");
  });

  it("swaps free text halfway", () => {
    expect(interpolateDate("Day 1", "Sep 3, 1939", 0.49)).toBe("Day 1");
    expect(interpolateDate("Day 1", "Sep 3, 1939", 0.5)).toBe("Sep 3, 1939");
  });

  it("takes the month style from the other end when the first is May", () => {
    expect(interpolateDate("May 1, 1940", "September 1, 1940", 0.5)).toBe("July 2, 1940");
    expect(interpolateDate("May 1, 1940", "Sep 1, 1940", 0.5)).toBe("Jul 2, 1940");
  });
});

describe("interpolateCasualties", () => {
  it("rolls whole numbers over the union of factions", () => {
    expect(interpolateCasualties({ red: 0, blue: 10 }, { red: 5, green: 100 }, 0.5)).toEqual({
      red: 3,
      blue: 5,
      green: 50,
    });
  });

  it("keeps the reference when nothing changes", () => {
    const a = { red: 5, blue: 0 };
    expect(interpolateCasualties(a, { red: 5 }, 0.5)).toBe(a);
  });

  it("returns the exact ends", () => {
    const a = { red: 0.4 };
    const b = { red: 9.6 };
    expect(interpolateCasualties(a, b, 0)).toBe(a);
    expect(interpolateCasualties(a, b, 1)).toBe(b);
  });
});

describe("interpolateCamera", () => {
  const pose = (patch: Partial<CameraPose> = {}): CameraPose => ({
    center: [0, 0],
    zoom: 4,
    bearing: 0,
    pitch: 0,
    ...patch,
  });
  /** Where a place sits on screen, in pixels from the centre, ignoring rotation. */
  const screenOffset = (camera: CameraPose, [lng, lat]: [number, number]) => {
    const size = 512 * 2 ** camera.zoom;
    const y = (value: number) => Math.log(Math.tan(Math.PI / 4 + (value * Math.PI) / 360));
    return [
      ((lng - camera.center[0]) / 360) * size,
      ((y(camera.center[1]) - y(lat)) / (2 * Math.PI)) * size,
    ] as const;
  };

  it("returns the ends themselves", () => {
    const a = pose();
    const b = pose({ zoom: 6 });
    expect(interpolateCamera(a, b, 0)).toBe(a);
    expect(interpolateCamera(a, b, 1)).toBe(b);
    expect(interpolateCamera(a, pose(), 0.4)).toBe(a);
  });

  it("moves halfway in projected space", () => {
    const mid = interpolateCamera(pose({ center: [0, 0] }), pose({ center: [20, 60] }), 0.5);
    expect(mid.center[0]).toBeCloseTo(10, 6);
    // Half the Mercator distance is further north than half the degrees.
    expect(mid.center[1]).toBeCloseTo(35.264, 2);
  });

  it("crosses the antimeridian the short way", () => {
    const mid = interpolateCamera(pose({ center: [170, 0] }), pose({ center: [-170, 0] }), 0.5);
    expect(Math.abs(mid.center[0])).toBeCloseTo(180, 6);
  });

  it("turns the short way", () => {
    const mid = interpolateCamera(pose({ bearing: 170 }), pose({ bearing: -170 }), 0.5);
    expect(Math.abs(mid.bearing)).toBeCloseTo(180, 6);
  });

  it("pushes in on a fixed point of the screen", () => {
    const a = pose({ center: [10, 50], zoom: 4 });
    const b = pose({ center: [14, 48], zoom: 7 });
    // The place that is at the same pixel in both poses must stay there throughout.
    const w0 = 2 ** -a.zoom;
    const w1 = 2 ** -b.zoom;
    const y = (value: number) => Math.log(Math.tan(Math.PI / 4 + (value * Math.PI) / 360));
    const solve = (from: number, to: number) => (to * w0 - from * w1) / (w0 - w1);
    const fixedLng = solve(a.center[0], b.center[0]);
    const fixedLat = (Math.atan(Math.sinh(solve(y(a.center[1]), y(b.center[1])))) * 180) / Math.PI;
    const [x0, y0] = screenOffset(a, [fixedLng, fixedLat]);
    for (const t of [0.2, 0.4, 0.6, 0.8]) {
      const [x, yy] = screenOffset(interpolateCamera(a, b, t), [fixedLng, fixedLat]);
      expect(x).toBeCloseTo(x0, 3);
      expect(yy).toBeCloseTo(y0, 3);
    }
  });

  it("never moves backwards", () => {
    const a = pose({ center: [0, 0], zoom: 8 });
    const b = pose({ center: [30, 0], zoom: 3 });
    let last = -1;
    for (let t = 0; t <= 1; t += 0.05) {
      const lng = interpolateCamera(a, b, t).center[0];
      expect(lng).toBeGreaterThanOrEqual(last);
      last = lng;
    }
  });
});

describe("interpolateMarkers", () => {
  it("moves, turns, scales and counts matched troops", () => {
    const [mid] = interpolateMarkers(
      [troop("a")],
      [troop("a", { position: [20, 50], rotation: 40, scale: 2, value: 2001 })],
      0.5,
    );
    expect(mid?.position[0]).toBeCloseTo(15, 6);
    expect(mid?.position[1]).toBeCloseTo(50, 6);
    expect(mid).toMatchObject({ rotation: 20, scale: 1.5, value: 1501 });
  });

  it("turns stamps the short way", () => {
    const [mid] = interpolateMarkers(
      [stamp("a", { rotation: 170 })],
      [stamp("a", { rotation: -170 })],
      0.5,
    );
    expect(Math.abs(mid?.rotation ?? 0)).toBe(180);
  });

  it("hands counters over around the middle", () => {
    const ids = (t: number) =>
      interpolateMarkers([troop("old")], [troop("new")], t).map((marker) => marker.id);
    expect(ids(0.1)).toEqual(["old"]);
    expect(ids(0.4)).toEqual([]);
    expect(ids(0.5)).toEqual(["new"]);
    expect(ids(0.9)).toEqual(["new"]);
  });

  it("sets new stamps off one after another", () => {
    const b = [stamp("1"), stamp("2"), stamp("3")];
    const count = (t: number) => interpolateMarkers([stamp("old")], b, t).length;
    expect([0.05, 0.2, 0.36, 0.56, 0.76, 0.99].map(count)).toEqual([1, 0, 1, 2, 3, 3]);
  });

  it("keeps references for markers that stand still", () => {
    const a = [troop("a"), troop("b")];
    const b = [troop("a"), troop("b", { value: 2000 })];
    const mid = interpolateMarkers(a, b, 0.5);
    expect(mid[0]).toBe(a[0]);
    expect(mid[1]).not.toBe(a[1]);
    expect(interpolateMarkers(a, [troop("a"), troop("b")], 0.5)).toBe(a);
  });

  it("keeps the order of the first side", () => {
    const mid = interpolateMarkers([troop("a"), troop("b")], [troop("b"), troop("c"), troop("a")], 0.6);
    expect(mid.map((marker) => marker.id)).toEqual(["a", "b", "c"]);
  });
});

describe("interpolateScene", () => {
  it("returns the ends themselves", () => {
    const a = scene();
    const b = scene({ date: "Sep 9, 1939", territories: { red: null } });
    expect(interpolateScene(a, b, 0, a.territories)).toBe(a);
    expect(interpolateScene(a, b, 1, b.territories)).toBe(b);
  });

  it("returns the first scene while nothing differs", () => {
    const a = scene({ troops: [troop("a")] });
    const b = { ...a, casualties: { red: 0 }, troops: [troop("a")] };
    expect(interpolateScene(a, b, 0.3, a.territories)).toBe(a);
  });

  it("composes every part and passes territories through by reference", () => {
    const territories = {};
    const pip = { src: "https://example.com/a.jpg", caption: "" };
    const a = scene({ troops: [troop("a")] });
    const b = scene({ date: "Sep 3, 1939", casualties: { red: 100 }, pip });
    const early = interpolateScene(a, b, 0.25, territories);
    expect(early.territories).toBe(territories);
    expect(early.casualties).toEqual({ red: 25 });
    expect(early.pip).toBeNull();
    expect(early.troops).toBe(a.troops);
    const late = interpolateScene(a, b, 0.5, territories);
    expect(late.date).toBe("Sep 2, 1939");
    expect(late.pip).toBe(pip);
  });

  describe("counters that change hands with the front", () => {
    const strip = (west: number, east: number): MultiPolygon => ({
      type: "MultiPolygon",
      coordinates: [[[[west, 40], [east, 40], [east, 60], [west, 60], [west, 40]]]],
    });
    /** Red holds everything west of the front, blue everything east of it. */
    const front = (x: number) => ({ red: strip(0, x), blue: strip(x, 40) });
    const at = (id: string, factionId: string | null, lng: number) =>
      troop(id, { factionId, position: [lng, 50] });
    const shown = (a: Scene, b: Scene, t: number, x: number) =>
      interpolateScene(a, b, t, front(x)).troops.map((marker) => marker.id);

    it("clears a leaving counter as soon as its land is lost", () => {
      const a = scene({ territories: front(10), troops: [at("old", "blue", 12)] });
      const b = scene({ territories: front(30) });
      expect(shown(a, b, 0.05, 11)).toEqual(["old"]);
      expect(shown(a, b, 0.15, 13)).toEqual([]);
    });

    it("holds an arriving counter back until its land is taken", () => {
      const a = scene({ territories: front(10) });
      const b = scene({ territories: front(30), troops: [at("new", "red", 28)] });
      expect(shown(a, b, 0.6, 22)).toEqual([]);
      expect(shown(a, b, 0.92, 28.5)).toEqual(["new"]);
      expect(shown(a, b, 0.95, 27)).toEqual(["new"]);
    });

    it("treats land that nobody holds as the neutrals' own", () => {
      const a = scene({ territories: front(10), troops: [at("neutral", null, 45)] });
      const b = scene({ territories: front(30) });
      expect(shown(a, b, 0.2, 15)).toEqual(["neutral"]);
      const taken = { ...front(15), red: strip(0, 50) };
      expect(interpolateScene(a, b, 0.2, taken).troops).toEqual([]);
    });

    it("leaves counters alone that were never on their own land", () => {
      const a = scene({ territories: front(10), troops: [at("raid", "red", 20)] });
      const b = scene({ territories: front(30), troops: [at("landing", "blue", 5)] });
      expect(shown(a, b, 0.2, 12)).toEqual(["raid"]);
      expect(shown(a, b, 0.6, 22)).toEqual(["landing"]);
    });

    it("never hides a counter that is only moving", () => {
      const a = scene({ territories: front(10), troops: [at("army", "red", 9)] });
      const b = scene({ territories: front(30), troops: [at("army", "red", 29)] });
      expect(shown(a, b, 0.5, 12)).toEqual(["army"]);
    });
  });
});
