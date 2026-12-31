import { afterEach, describe, expect, it } from "vitest";
import {
  boutCues,
  boutSchedule,
  boutScenes,
  INTRO_SECONDS,
  OUTRO_SECONDS,
  ROUND_NAMES,
} from "@/lib/fights/bout";
import { FIGHT_SCENES, fightSeconds, type FightSceneId } from "@/lib/fights/scenes";
import { pickCountry, removeCountry, setSlot } from "@/components/fight/fightActions";
import { useFightStore } from "@/store/fightStore";
import type { Flag } from "@/types/war";

const flag = (label: string): Flag => ({ id: label, label, code: null, src: null });
const parties = [
  { side: 0, flag: flag("Left") },
  { side: 1, flag: flag("Right") },
] as const;

describe("the fights of a bout", () => {
  it("puts both fights on foot in front of the long one", () => {
    expect(boutScenes("all", () => 0)).toEqual(["assault", "defence", "finale"]);
    expect(boutScenes("all", () => 0.9)).toEqual(["defence", "assault", "finale"]);
  });

  it("keeps to one kind of fight when asked to", () => {
    expect(boutScenes("soldiers", () => 0)).toEqual(["assault", "defence"]);
    expect(boutScenes("tanks")).toEqual(["duel"]);
    expect(boutScenes("bombing")).toEqual(["bombing"]);
  });

  it("has a name for every fight", () => {
    for (const id of Object.keys(FIGHT_SCENES) as FightSceneId[]) {
      expect(ROUND_NAMES[id]).toBeTruthy();
    }
  });

  it("keeps each country in its corner, whoever wins", () => {
    for (const winner of [0, 1] as const) {
      const cues = boutCues(["assault", "finale"], parties, winner);
      expect(cues.map((cue) => cue.position)).toEqual([0, 1]);
      for (const cue of cues) {
        // Unmirrored, the winner comes from the left.
        const [left, right] = cue.isMirrored ? [cue.loser, cue.winner] : [cue.winner, cue.loser];
        expect(left).toBe(parties[0]);
        expect(right).toBe(parties[1]);
        expect(cue.winner).toBe(parties[winner]);
      }
    }
  });

  it("plays them one after the other between a title and the winner", () => {
    const cues = boutCues(["assault", "duel"], parties, 0);
    const { stops, seconds } = boutSchedule(cues);
    expect(stops[0]?.from).toBe(INTRO_SECONDS);
    expect(stops[0]?.to).toBeCloseTo(INTRO_SECONDS + fightSeconds("assault"));
    expect(stops[1]?.from).toBe(stops[0]?.to);
    expect(seconds).toBeCloseTo((stops[1]?.to ?? 0) + OUTRO_SECONDS);
  });
});

describe("picking the two countries", () => {
  afterEach(() => useFightStore.setState(useFightStore.getInitialState()));
  const countries = () => useFightStore.getState().countries;

  it("fills the left corner, then the right one", () => {
    pickCountry("FRA");
    pickCountry("ESP");
    expect(countries()).toEqual(["FRA", "ESP"]);
  });

  it("swaps a country over instead of having it fight itself", () => {
    pickCountry("FRA");
    pickCountry("ESP");
    setSlot(0);
    pickCountry("ESP");
    expect(countries()).toEqual(["ESP", "FRA"]);
  });

  it("goes back to the corner that was emptied", () => {
    pickCountry("FRA");
    pickCountry("ESP");
    removeCountry(0);
    pickCountry("ITA");
    expect(countries()).toEqual(["ITA", "ESP"]);
  });
});
