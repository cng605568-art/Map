import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Atlas } from "@/lib/battle/atlas";
import { runBattle } from "@/lib/battle/director";
import { canFight, type CountryStats, homeOf, troopsOf, withParts } from "@/lib/battle/roster";
import type { BattleRequest, BattleResult } from "@/lib/battle/types";
import { worldX, worldY } from "@/lib/conquest/mesh";
import { WarReel } from "@/lib/conquest/watch";
import { combine } from "@/lib/geo/engine";
import { regionAreaKm2 } from "@/lib/geo/fixed";
import { toRegion } from "@/lib/geo/region";
import type { TerritoryMap } from "@/types/war";

function readData(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`../public/data/${name}`, import.meta.url), "utf8"));
}

const stats = readData("country-stats.json") as CountryStats;
const atlas = new Atlas(
  readData("countries-50m.json") as ConstructorParameters<typeof Atlas>[0],
  stats,
);

const REFERENCE = { width: 1264, height: 716 };
const COLORS = ["#dc2626", "#0284c7", "#16a34a", "#7e22ce"];

function battle(lineup: string[][], patch: Partial<BattleRequest> = {}): BattleResult {
  const roster = atlas.countries(lineup.flat());
  return runBattle(
    {
      sides: lineup.map((ids, i) => {
        const countries = ids
          .map((id) => roster.get(id))
          .filter((country) => country !== undefined)
          .sort((a, b) => b.troops - a.troops);
        const [leader] = countries;
        return {
          id: `side-${i}`,
          name: ids.length === 1 && leader ? leader.name : `Alliance ${i + 1}`,
          fill: COLORS[i] ?? "#000000",
          border: "#ffffff",
          countries,
        };
      }),
      balance: "real",
      seconds: 24,
      seed: 7,
      startDay: 20_800,
      frame: REFERENCE,
      ...patch,
    },
    atlas.isLand,
  );
}

function areas(territories: TerritoryMap): Record<string, number> {
  return Object.fromEntries(
    Object.entries(territories).map(([id, land]) => [id, regionAreaKm2(toRegion(land))]),
  );
}

function sum(values: Record<string, number>): number {
  return Object.values(values).reduce((a, b) => a + b, 0);
}

describe("country figures", () => {
  it("know every country on the map", () => {
    const topology = readData("countries-50m.json") as {
      objects: { countries: { geometries: { properties: { id: string } }[] } };
    };
    const ids = topology.objects.countries.geometries.map((g) => g.properties.id);
    expect(ids.filter((id) => !(id in stats))).toEqual([]);
  });

  it("give larger and richer countries larger armies", () => {
    expect(troopsOf(stats.USA)).toBeGreaterThan(troopsOf(stats.CAN));
    expect(troopsOf(stats.DEU)).toBeGreaterThan(troopsOf(stats.LUX));
    expect(troopsOf(undefined)).toBe(0);
  });

  it("leave places without people out of it", () => {
    expect(canFight(stats.ATA)).toBe(false);
    expect(canFight(stats.FRA)).toBe(true);
    expect(canFight(undefined)).toBe(false);
  });

  it("call up detached parts with their country", () => {
    expect(withParts("USA")).toEqual(["USA", "USK", "USH"]);
    expect(homeOf("USK")).toBe("USA");
    expect(homeOf("CRM")).toBe("UKR");
    expect(homeOf("FRA")).toBe("FRA");
  });
});

describe("a battle between two countries", () => {
  const result = battle([["DEU"], ["FRA"]]);
  const { keyframes, outcome, log, factions } = result;
  const loser = factions.find((faction) => faction.id !== outcome.winnerId)!;

  it("lasts as long as asked for", () => {
    const total = keyframes.slice(0, -1).reduce((ms, k) => ms + k.transitionMs, 0);
    expect(total / 1000).toBeCloseTo(24, 0);
  });

  it("starts with everyone at home and ends with one side holding everything", () => {
    const start = areas(keyframes[0]!.scene.territories);
    const end = areas(keyframes.at(-1)!.scene.territories);
    expect(start["side-0"]).toBeGreaterThan(330_000);
    expect(start["side-1"]).toBeGreaterThan(500_000);
    expect(end[loser.id] ?? 0).toBe(0);
    expect(Math.abs(end[outcome.winnerId]! - sum(start))).toBeLessThan(sum(start) * 0.002);
  });

  it("never gives the same land to both, nor loses any", () => {
    const whole = sum(areas(keyframes[0]!.scene.territories));
    for (const { scene } of keyframes) {
      const [a, b] = ["side-0", "side-1"].map((id) => toRegion(scene.territories[id]));
      expect(regionAreaKm2(combine(a!, b!, "intersection").region)).toBeLessThan(1);
      expect(Math.abs(sum(areas(scene.territories)) - whole)).toBeLessThan(whole * 0.002);
    }
  });

  it("only ever adds casualties", () => {
    for (const id of ["side-0", "side-1"]) {
      const counts = keyframes.map(({ scene }) => scene.casualties[id] ?? 0);
      expect(counts[0]).toBe(0);
      expect(counts).toEqual([...counts].sort((x, y) => x - y));
      expect(counts.at(-1)).toBeGreaterThan(0);
    }
  });

  it("runs its calendar forwards", () => {
    const days = keyframes.map(({ scene }) => Date.parse(scene.date));
    expect(days).toEqual([...days].sort((x, y) => x - y));
    expect(new Set(days).size).toBe(days.length);
  });

  it("tells the story in order, from the first shot to the winner", () => {
    const positions = log.map((entry) => entry.position);
    expect(positions).toEqual([...positions].sort((x, y) => x - y));
    expect(log[0]?.kind).toBe("start");
    expect(log.at(-1)?.kind).toBe("victory");
    expect(log.at(-1)?.position).toBeLessThanOrEqual(keyframes.length - 1);
    // Whatever makes a headline can be read again in the log.
    const told = new Set(log.map((entry) => entry.text));
    const headlines = keyframes.flatMap(({ scene }) => scene.headline?.text ?? []);
    expect(headlines.length).toBeGreaterThan(1);
    expect(headlines.filter((text) => !told.has(text))).toEqual([]);
  });

  it("comes with shots the map can show", () => {
    for (const { camera } of keyframes) {
      expect(Math.abs(camera.center[0])).toBeLessThanOrEqual(180);
      expect(Math.abs(camera.center[1])).toBeLessThan(80);
      expect(camera.zoom).toBeGreaterThan(1);
      expect(camera.zoom).toBeLessThan(12);
    }
  });

  it("is fought the same way again from the same seed, and differently from another", () => {
    expect(battle([["DEU"], ["FRA"]])).toEqual(result);
    expect(battle([["DEU"], ["FRA"]], { seed: 8 }).keyframes).not.toEqual(keyframes);
  });
});

describe("chances", () => {
  const winners = (lineup: string[][], balance: BattleRequest["balance"]) =>
    [1, 2, 3, 4, 5, 6].map((seed) => battle(lineup, { balance, seed }).outcome.winnerId);

  it("favour the far stronger side when armies are real", () => {
    expect(new Set(winners([["USA"], ["CUB"]], "real"))).toEqual(new Set(["side-0"]));
  });

  it("are open when armies are even", () => {
    expect(new Set(winners([["DEU"], ["FRA"]], "even")).size).toBe(2);
  });
});

describe("other wars", () => {
  const cases: [string, string[][]][] = [
    [
      "three alliances",
      [
        ["DEU", "ITA"],
        ["FRA", "GBR", "ESP"],
        ["POL", "UKR", "ROU"],
      ],
    ],
    ["islands with no land border", [["JPN"], ["PHL"]]],
    ["an ocean apart", [["BRA"], ["AUS"]]],
    ["across the date line", [["USA"], ["RUS"]]],
    ["a country inside another", [["ZAF"], ["LSO"]]],
    ["two of the smallest", [["MCO"], ["VAT"]]],
    ["the smallest against the largest", [["VAT"], ["RUS"]]],
  ];
  it.each(cases)("%s: somebody wins", (_, lineup) => {
    const { outcome, keyframes, factions } = battle(lineup);
    const end = areas(keyframes.at(-1)!.scene.territories);
    expect(end[outcome.winnerId]).toBeGreaterThan(0);
    for (const { id } of factions) {
      if (id !== outcome.winnerId) expect(end[id] ?? 0).toBe(0);
    }
    for (const side of outcome.sides) {
      expect(side.land).toHaveLength(keyframes.length);
      expect(Number.isFinite(side.casualties)).toBe(true);
    }
  });

  it("are framed for a phone held upright too", () => {
    const { keyframes } = battle([["DEU"], ["FRA"]], { frame: { width: 1264, height: 1560 } });
    expect(keyframes.every(({ camera }) => Number.isFinite(camera.zoom))).toBe(true);
  });
});

describe("the same battle for another picture", () => {
  it("is the same war, only with other cameras", () => {
    const tall = battle([["DEU"], ["FRA"]], { frame: { width: 1264, height: 2400 } });
    const wide = battle([["DEU"], ["FRA"]], { frame: { width: 1273, height: 716 } });
    expect(wide.outcome).toEqual(tall.outcome);
    expect(wide.film.ticks).toEqual(tall.film.ticks);
    expect(wide.film.flips).toEqual(tall.film.flips);
    expect(wide.keyframes.map((k) => k.scene.headline)).toEqual(
      tall.keyframes.map((k) => k.scene.headline),
    );
    expect(wide.film.shots).not.toEqual(tall.film.shots);
  });
});

describe("armies along the fronts", () => {
  /** Who holds the ground under each unit, as it is drawn at that moment. */
  function standing({ film, keyframes }: BattleResult) {
    const { grid, home, squares, flips } = film;
    const area = grid.width * grid.height;
    const cellAt = new Map<number, number>();
    squares.forEach((square, i) => {
      const cell = film.cells[i]!;
      // Only the sheet that a cell belongs to, not what reaches over its edge.
      if (Math.floor(square / area) === home[cell]) cellAt.set(square % area, cell);
    });
    const reel = new WarReel(film);
    const owner = home.slice();
    let flip = 0;
    const found: { at: number; code: string | null; side: number }[] = [];
    for (let at = 0; at < keyframes.length - 1; at += 0.25) {
      const { units, tick } = reel.frameAt(at);
      for (; flip < flips.tick.length && flips.tick[flip]! <= tick; flip += 1) {
        owner[flips.cell[flip]!] = flips.to[flip]!;
      }
      for (const { flag, position } of units) {
        const x = Math.floor((worldX(position[0]) - grid.x) / grid.cell);
        const y = Math.floor((worldY(position[1]) - grid.y) / grid.cell);
        const cell = cellAt.get(y * grid.width + x);
        found.push({ at, code: flag.code, side: cell === undefined ? -1 : owner[cell]! });
      }
    }
    return found;
  }

  it("stand on their own ground, on both sides", () => {
    const result = battle([["DEU"], ["FRA"]], { balance: "even" });
    const units = standing(result);
    const sideOf = new Map([
      ["de", 0],
      ["fr", 1],
    ]);
    expect(units.length).toBeGreaterThan(2000);
    const own = units.filter(({ code, side }) => side === sideOf.get(code ?? ""));
    // The rest is right at the line, where the ground is changing hands.
    expect(own.length / units.length).toBeGreaterThan(0.94);
    for (const code of sideOf.keys()) {
      expect(units.filter((unit) => unit.code === code).length).toBeGreaterThan(500);
    }
  });

  it("carry the flag of their own country, for as long as it is in the war", () => {
    const { film, log, keyframes } = battle(
      [
        ["MYS", "IDN"],
        ["THA", "VNM"],
      ],
      { balance: "even", seed: 3 },
    );
    expect(film.flags.map(({ code }) => code).sort()).toEqual(["id", "my", "th", "vn"]);
    const used = new Set(film.units.map(({ flag }) => film.flags[flag]?.code));
    expect(used.size).toBe(4);
    const given = log.find(({ kind }) => kind === "surrender");
    expect(given).toBeDefined();
    const reel = new WarReel(film);
    const allies = (at: number) =>
      Object.values(keyframes[Math.floor(at)]!.scene.allies)
        .flat()
        .map(({ code }) => code);
    // The flag of an ally leaves the panel when it surrenders; a moment later its units are gone.
    for (let at = 1; at < keyframes.length - 1; at += 0.5) {
      if (allies(at).includes("my") || allies(at - 1).includes("my")) continue;
      expect(reel.frameAt(at).units.some(({ flag }) => flag.code === "my")).toBe(false);
    }
  });

  it("march instead of jumping", () => {
    const { film, keyframes } = battle([["ESP"], ["FRA"]], { balance: "even" });
    const last = keyframes.length - 1;
    const perFrame = last / (film.seconds * 60);
    const reel = new WarReel(film);
    for (const track of film.units) {
      const count = track.points.length / 2;
      const alone = new WarReel({ ...film, units: [track] });
      let before: number[] | null = null;
      for (let n = 0; n < 60; n += 1) {
        const at = track.start + n * perFrame;
        if (at > track.start + track.step * (count - 1)) break;
        const [unit] = alone.frameAt(at).units;
        if (!unit) continue;
        const scale = 512 * 2 ** reel.poseAt(at).zoom;
        const now = [worldX(unit.position[0]), worldY(unit.position[1])];
        if (before) {
          expect(Math.hypot(now[0]! - before[0]!, now[1]! - before[1]!) * scale).toBeLessThan(6);
        }
        before = now;
      }
    }
  });
});
