import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Atlas } from "@/lib/battle/atlas";
import { runBattle } from "@/lib/battle/director";
import { canFight, type CountryStats, homeOf, troopsOf, withParts } from "@/lib/battle/roster";
import type { BattleRequest, BattleResult } from "@/lib/battle/types";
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
    ["three alliances", [["DEU", "ITA"], ["FRA", "GBR", "ESP"], ["POL", "UKR", "ROU"]]],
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
