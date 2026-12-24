import { readFileSync } from "node:fs";
import { feature } from "topojson-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addCountry,
  addSide,
  drawLots,
  enterBattle,
  keepBattle,
  leaveBattle,
  nameOf,
  removeSide,
  renameSide,
  setActiveSide,
  setBattleMode,
  toggleCountry,
} from "@/components/battle/battleActions";
import { searchCountries } from "@/components/editor/panels/CountrySearch";
import { parseProjectFile } from "@/lib/projectIO";
import { newSide, useBattleStore } from "@/store/battleStore";
import { useMapStore } from "@/store/mapStore";
import { useWarStore } from "@/store/warStore";
import type { CountryCollection } from "@/types/war";

function readData(name: string) {
  return JSON.parse(readFileSync(new URL(`../public/data/${name}`, import.meta.url), "utf8"));
}

const topology = readData("countries-50m.json");
const countries = feature(topology, topology.objects.countries) as unknown as CountryCollection;
const stats = readData("country-stats.json");

const lineup = () => useBattleStore.getState().sides.map((side) => side.countryIds);

beforeEach(() => {
  vi.stubGlobal("fetch", () => Promise.resolve(new Response(JSON.stringify(stats))));
  useMapStore.setState({ countries });
  useWarStore.getState().newProject();
  useBattleStore.setState({
    phase: "off",
    mode: "duel",
    sides: [newSide(0), newSide(1)],
    activeSide: 0,
    stats,
    result: null,
    error: null,
  });
});

afterEach(() => {
  leaveBattle();
  vi.unstubAllGlobals();
});

describe("switching between the editor and Battle", () => {
  it("brings the open project back exactly as it was", () => {
    const store = useWarStore.getState();
    store.setProjectName("My war");
    store.setTool("brush");
    store.captureKeyframe();
    const { factions, scene, keyframes, activeKeyframeId, past, settings } = useWarStore.getState();

    enterBattle();
    addCountry("DEU");
    addCountry("FRA");
    expect(useWarStore.getState().factions.map((f) => f.name)).toEqual(["Germany", "France"]);
    expect(useWarStore.getState().keyframes).toEqual([]);

    leaveBattle();
    const after = useWarStore.getState();
    expect(after.projectName).toBe("My war");
    expect(after.tool).toBe("brush");
    expect(after.factions).toBe(factions);
    expect(after.scene).toBe(scene);
    expect(after.keyframes).toBe(keyframes);
    expect(after.past).toBe(past);
    expect(after.settings).toBe(settings);
    expect(after.activeKeyframeId).toBe(activeKeyframeId);
    expect(useBattleStore.getState().phase).toBe("off");
  });

  it("can turn the battle into the open project", () => {
    enterBattle();
    addCountry("DEU");
    addCountry("FRA");
    keepBattle();
    expect(useBattleStore.getState().phase).toBe("off");
    expect(useWarStore.getState().projectName).toBe("Germany vs France");
    // Nothing is waiting backstage any more.
    leaveBattle();
    expect(useWarStore.getState().projectName).toBe("Germany vs France");
  });
});

describe("a duel", () => {
  beforeEach(() => {
    enterBattle();
  });

  it("fills one side after the other", () => {
    toggleCountry("DEU");
    expect(useBattleStore.getState().activeSide).toBe(1);
    toggleCountry("FRA");
    expect(lineup()).toEqual([["DEU"], ["FRA"]]);
  });

  it("lets go of a country tapped again, and offers its place", () => {
    toggleCountry("DEU");
    toggleCountry("FRA");
    toggleCountry("DEU");
    expect(lineup()).toEqual([[], ["FRA"]]);
    expect(useBattleStore.getState().activeSide).toBe(0);
  });

  it("takes Alaska for the United States", () => {
    toggleCountry("USK");
    expect(lineup()[0]).toEqual(["USA"]);
  });

  it("does not send penguins to war", () => {
    expect(addCountry("ATA")).toBe(false);
    expect(lineup()).toEqual([[], []]);
  });

  it("draws two different countries", () => {
    for (let i = 0; i < 20; i++) {
      drawLots();
      const [a, b] = lineup();
      expect(a).toHaveLength(1);
      expect(b).toHaveLength(1);
      expect(a).not.toEqual(b);
    }
  });
});

describe("alliances", () => {
  beforeEach(() => {
    enterBattle();
    setBattleMode("alliance");
  });

  it("collect countries, and never share one", () => {
    addCountry("DEU");
    addCountry("ITA");
    setActiveSide(1);
    addCountry("FRA");
    toggleCountry("ITA");
    expect(lineup()).toEqual([["DEU"], ["FRA", "ITA"]]);
  });

  it("go by the country's name while it is alone, unless named by hand", () => {
    addCountry("DEU");
    const side = () => useBattleStore.getState().sides[0]!;
    expect(nameOf(side())).toBe("Germany");
    addCountry("ITA");
    expect(nameOf(side())).toBe("Red Alliance");
    renameSide(0, "  Central   Powers ");
    expect(nameOf(side())).toBe("Central Powers");
    renameSide(0, " ");
    expect(nameOf(side())).toBe("Red Alliance");
  });

  it("can be up to six, each with a colour of its own", () => {
    for (let i = 0; i < 8; i++) addSide();
    const { sides } = useBattleStore.getState();
    expect(sides).toHaveLength(6);
    expect(new Set(sides.map((side) => side.fill)).size).toBe(6);
    removeSide(2);
    addSide();
    expect(new Set(useBattleStore.getState().sides.map((side) => side.id)).size).toBe(6);
  });

  it("keep their strongest member when they shrink to a duel", () => {
    addCountry("LUX");
    addCountry("DEU");
    setActiveSide(1);
    addCountry("FRA");
    addSide();
    addCountry("POL");
    setBattleMode("duel");
    expect(lineup()).toEqual([["DEU"], ["FRA"]]);
  });

  it("are drawn without leaving a side empty", () => {
    addSide();
    drawLots();
    const all = lineup();
    expect(all.every((ids) => ids.length > 0)).toBe(true);
    expect(new Set(all.flat()).size).toBe(all.flat().length);
  });
});

describe("searching for a country", () => {
  const first = (query: string) => searchCountries(countries, query)[0]?.properties.name;

  it("puts the country before the parts that share its flag", () => {
    for (const name of ["Ukraine", "Spain", "Portugal", "Chile", "Ecuador", "Australia"]) {
      expect(first(name.toLowerCase())).toBe(name);
    }
    expect(first("crimea")).toBe("Crimea");
    expect(first("usa")).toBe("United States");
  });
});

describe("headlines in project files", () => {
  const withHeadline = (headline: unknown) => {
    const file = JSON.parse(JSON.stringify(useWarStore.getState().exportProject()));
    file.scene.headline = headline;
    return parseProjectFile(JSON.stringify(file)).scene.headline;
  };

  it("survive saving and opening", () => {
    useWarStore.getState().setHeadline({ text: "Paris falls", flag: null });
    const file = JSON.stringify(useWarStore.getState().exportProject());
    expect(parseProjectFile(file).scene.headline).toEqual({ text: "Paris falls", flag: null });
  });

  it("are dropped when they make no sense", () => {
    expect(withHeadline(42) ?? null).toBeNull();
    expect(withHeadline({ text: "", flag: null }) ?? null).toBeNull();
    expect(withHeadline(undefined) ?? null).toBeNull();
  });
});
