import type { MultiPolygon } from "geojson";
import { beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_CAMERA,
  DEFAULT_SETTINGS,
  DEFAULT_TRANSITION_MS,
  HISTORY_LIMIT,
} from "@/lib/constants";
import { leadFactionId, useWarStore } from "@/store/warStore";
import type { Faction, Keyframe, ProjectFile, Scene, TerritoryUpdate } from "@/types/war";
import { PROJECT_FORMAT, PROJECT_VERSION } from "@/types/war";

const state = () => useWarStore.getState();

/** A one-degree square, told apart by its western edge. */
function square(west: number): MultiPolygon {
  return {
    type: "MultiPolygon",
    coordinates: [[[[west, 0], [west + 1, 0], [west + 1, 1], [west, 1], [west, 0]]]],
  };
}

function update(patch: Partial<TerritoryUpdate>): TerritoryUpdate {
  return { changed: {}, gainedKm2: 0, lostKm2: {}, ...patch };
}

function sceneWith(patch: Partial<Scene>): Scene {
  return { ...state().scene, ...patch };
}

function keyframe(id: string, transitionMs = 1000): Keyframe {
  return { id, scene: sceneWith({ date: id }), camera: DEFAULT_CAMERA, transitionMs };
}

function project(patch: Partial<ProjectFile> = {}): ProjectFile {
  return {
    format: PROJECT_FORMAT,
    version: PROJECT_VERSION,
    name: "Loaded",
    savedAt: "1939-11-18T00:00:00.000Z",
    factions: state().factions.slice(0, 2),
    scene: sceneWith({ date: "Loaded scene" }),
    camera: { ...DEFAULT_CAMERA, zoom: 6 },
    keyframes: [],
    settings: DEFAULT_SETTINGS,
    ...patch,
  };
}

const factionIds = () => state().factions.map((f) => f.id);
const keyframeIds = () => state().keyframes.map((k) => k.id);
const faction = (id: string): Faction => {
  const found = state().factions.find((f) => f.id === id);
  if (!found) throw new Error(`No faction ${id}`);
  return found;
};

beforeEach(() => {
  useWarStore.setState(useWarStore.getInitialState(), true);
});

describe("history", () => {
  it("steps back and forward through edits", () => {
    state().setDate("one");
    state().setDate("two");
    state().undo();
    expect(state().scene.date).toBe("one");
    state().undo();
    expect(state().scene.date).toBe("Nov 18, 1939");
    state().redo();
    state().redo();
    expect(state().scene.date).toBe("two");
    expect(state().future).toHaveLength(0);
  });

  it("does nothing at either end", () => {
    const before = state();
    before.undo();
    before.redo();
    expect(state()).toBe(before);
  });

  it("drops the redo steps on a new edit", () => {
    state().setDate("one");
    state().undo();
    state().setDate("other");
    expect(state().future).toHaveLength(0);
    state().redo();
    expect(state().scene.date).toBe("other");
  });

  it("keeps a limited number of steps, dropping the oldest", () => {
    for (let i = 0; i <= HISTORY_LIMIT; i += 1) state().setDate(`edit ${i}`);
    expect(state().past).toHaveLength(HISTORY_LIMIT);
    for (let i = 0; i <= HISTORY_LIMIT; i += 1) state().undo();
    expect(state().scene.date).toBe("edit 0");
  });

  it("restores the very same objects, so nothing is redrawn needlessly", () => {
    const { scene, factions } = state();
    state().setDate("changed");
    state().undo();
    expect(state().scene).toBe(scene);
    expect(state().factions).toBe(factions);
  });

  it("clears the selection and never leaves a missing faction active", () => {
    const id = state().addFaction();
    state().select({ type: "troop", id: "t" });
    expect(state().activeFactionId).toBe(id);
    state().undo();
    expect(state().activeFactionId).toBe("red");
    expect(state().selection).toBeNull();
  });

  it("stands still during playback", () => {
    state().setDate("changed");
    state().setPlayback({ status: "playing" });
    state().undo();
    expect(state().scene.date).toBe("changed");
  });
});

describe("strokes", () => {
  const paint = (west: number, factionId: string | null = "red") =>
    state().applyTerritoryUpdate(update({ changed: { red: square(west) } }), factionId);

  it("is one undo step however many updates it took", () => {
    const { scene } = state();
    state().beginStroke();
    expect(state().isPainting).toBe(true);
    paint(0);
    paint(1);
    paint(2);
    state().endStroke();
    expect(state().isPainting).toBe(false);
    expect(state().past).toHaveLength(1);
    state().undo();
    expect(state().scene).toBe(scene);
  });

  it("leaves no undo step when it changed nothing", () => {
    state().setDate("earlier edit");
    state().beginStroke();
    state().endStroke();
    expect(state().past).toHaveLength(1);
    state().undo();
    expect(state().scene.date).toBe("Nov 18, 1939");
  });

  it("only gives up the redo steps once it changes something", () => {
    state().setDate("undone");
    state().undo();
    state().beginStroke();
    state().endStroke();
    expect(state().future).toHaveLength(1);
    state().beginStroke();
    paint(0);
    state().endStroke();
    expect(state().future).toHaveLength(0);
  });

  it("applies an undo pressed before the engine was done", () => {
    const { scene } = state();
    state().beginStroke();
    paint(0);
    state().undo();
    state().undo();
    paint(1);
    expect(state().isPainting).toBe(true);
    state().endStroke();
    expect(state().scene).toBe(scene);
    expect(state().past).toHaveLength(0);
    state().redo();
    expect(state().scene.territories.red).toEqual(square(1));
  });

  it("does not take back an older edit when the stroke itself did nothing", () => {
    state().setDate("keep me");
    state().beginStroke();
    state().undo();
    state().endStroke();
    expect(state().scene.date).toBe("keep me");
  });

  it("lets redo cancel a waiting undo", () => {
    state().beginStroke();
    paint(0);
    state().undo();
    state().redo();
    state().endStroke();
    expect(state().scene.territories.red).toEqual(square(0));
  });

  it("ends without effect after another project took over", () => {
    state().beginStroke();
    paint(0);
    state().undo();
    state().loadProject(project());
    expect(state().isPainting).toBe(false);
    state().setDate("edit in the new project");
    state().endStroke();
    expect(state().scene.date).toBe("edit in the new project");
    expect(state().past).toHaveLength(1);
  });

  it("deselects, so no popover hangs over the brush", () => {
    state().select({ type: "stamp", id: "s" });
    state().beginStroke();
    expect(state().selection).toBeNull();
  });
});

describe("applyTerritoryUpdate", () => {
  const rates = { attackerLossPerKm2: 2, defenderLossPerKm2: 3 };

  beforeEach(() => {
    state().setSettings(rates);
  });

  it("replaces only the factions that changed", () => {
    useWarStore.setState({ scene: sceneWith({ territories: { red: square(0), blue: square(5) } }) });
    const { blue } = state().scene.territories;
    state().applyTerritoryUpdate(update({ changed: { red: square(1) } }), "red");
    expect(state().scene.territories.blue).toBe(blue);
    expect(state().scene.territories.red).toEqual(square(1));
  });

  it("records total annexation as no land", () => {
    useWarStore.setState({ scene: sceneWith({ territories: { blue: square(5) } }) });
    state().applyTerritoryUpdate(update({ changed: { red: square(5), blue: null } }), "red");
    expect(state().scene.territories.blue).toBeNull();
  });

  it("charges the attacker for all land taken and the defender for land lost", () => {
    state().applyTerritoryUpdate(update({ gainedKm2: 100, lostKm2: { blue: 40 } }), "red");
    expect(state().scene.casualties).toEqual({ red: 200, blue: 120, purple: 0 });
  });

  it("books a vassal's losses under its overlord", () => {
    const attacker = state().addFaction({ overlordId: "red" });
    const defender = state().addFaction({ overlordId: "blue" });
    state().applyTerritoryUpdate(update({ gainedKm2: 10, lostKm2: { [defender]: 10 } }), attacker);
    expect(state().scene.casualties).toMatchObject({ red: 20, blue: 30, [attacker]: 0, [defender]: 0 });
  });

  it("charges nobody for land passed around inside one coalition", () => {
    const vassal = state().addFaction({ overlordId: "red" });
    state().applyTerritoryUpdate(update({ gainedKm2: 50, lostKm2: { [vassal]: 50 } }), "red");
    expect(state().scene.casualties.red).toBe(0);
    state().applyTerritoryUpdate(update({ gainedKm2: 50, lostKm2: { red: 30, blue: 20 } }), vassal);
    expect(state().scene.casualties).toMatchObject({ red: 40, blue: 60 });
  });

  it("costs nothing to erase, or while counting is off", () => {
    state().applyTerritoryUpdate(update({ lostKm2: { blue: 500 } }), null);
    state().setSettings({ autoCasualties: false });
    state().applyTerritoryUpdate(update({ gainedKm2: 10, lostKm2: { blue: 10 } }), "red");
    expect(state().scene.casualties).toEqual({ red: 0, blue: 0, purple: 0 });
  });

  it("never lets rounding in the engine lower a count", () => {
    state().applyTerritoryUpdate(update({ gainedKm2: 1, lostKm2: { red: 5, blue: -1 } }), "red");
    expect(state().scene.casualties).toEqual({ red: 0, blue: 0, purple: 0 });
  });

  it("ignores land for a faction that was deleted meanwhile", () => {
    state().removeFaction("red");
    const before = state();
    before.applyTerritoryUpdate(update({ changed: { red: square(0) }, gainedKm2: 9 }), "red");
    expect(state()).toBe(before);
  });
});

describe("factions", () => {
  it("hands out unused colours", () => {
    const fills = [state().addFaction(), state().addFaction()].map((id) => faction(id).fill);
    const all = state().factions.map((f) => f.fill);
    expect(new Set(all).size).toBe(all.length);
    expect(fills).not.toContain("#dc2626");
  });

  it("keeps handing out colours after the palette runs out", () => {
    for (let i = 0; i < 30; i += 1) state().addFaction();
    expect(state().factions.every((f) => /^#[0-9a-f]{6}$/.test(f.fill))).toBe(true);
    expect(new Set(factionIds()).size).toBe(33);
  });

  it("makes a new faction active, and hides a vassal's own row", () => {
    const lead = state().addFaction({ name: "Lead" });
    expect(state().activeFactionId).toBe(lead);
    expect(faction(lead)).toMatchObject({ name: "Lead", hudVisible: true, overlordId: null });
    const vassal = state().addFaction({ overlordId: lead });
    expect(faction(vassal)).toMatchObject({ hudVisible: false, overlordId: lead });
  });

  it("removes everything that belonged to a deleted faction", () => {
    const vassal = state().addFaction({ overlordId: "red" });
    state().addAlly("red", { id: "flag-it", label: "Italy", code: "it", src: null });
    const [troop] = state().addTroops([
      { factionId: "red", position: [0, 0], value: 1, rotation: 0, scale: 1 },
    ]);
    useWarStore.setState({
      scene: sceneWith({ territories: { red: square(0), blue: square(5) } }),
      activeFactionId: "red",
    });
    const before = state().scene;
    state().removeFaction("red");
    const { scene } = state();
    expect(Object.keys(scene.territories)).toEqual(["blue"]);
    expect(scene.casualties).not.toHaveProperty("red");
    expect(scene.allies).not.toHaveProperty("red");
    expect(scene.troops).toEqual([]);
    state().undo();
    expect(state().scene.troops).toMatchObject([{ id: troop, factionId: "red" }]);
    state().redo();
    expect(faction(vassal)).toMatchObject({ overlordId: null, hudVisible: true });
    expect(factionIds()).toContain(state().activeFactionId);

    state().undo();
    expect(state().scene).toBe(before);
    expect(faction(vassal).overlordId).toBe("red");
  });

  it("refuses to delete the last one", () => {
    state().removeFaction("red");
    state().removeFaction("blue");
    state().removeFaction("purple");
    expect(factionIds()).toEqual(["purple"]);
  });

  it("refuses overlord loops of any length", () => {
    state().updateFaction("red", { overlordId: "red" });
    expect(faction("red").overlordId).toBeNull();
    state().updateFaction("blue", { overlordId: "red" });
    state().updateFaction("purple", { overlordId: "blue" });
    const { past } = state();
    state().updateFaction("red", { overlordId: "purple" });
    expect(faction("red").overlordId).toBeNull();
    expect(state().past).toBe(past);
    // Moving within the tree is fine.
    state().updateFaction("purple", { overlordId: "red" });
    expect(faction("purple").overlordId).toBe("red");
  });

  it("moves within the list and stops at the ends", () => {
    state().moveFaction("purple", -1);
    expect(factionIds()).toEqual(["red", "purple", "blue"]);
    state().moveFaction("red", -1);
    state().moveFaction("blue", 1);
    expect(factionIds()).toEqual(["red", "purple", "blue"]);
  });

  it("lists each ally once", () => {
    const italy = { id: "flag-it", label: "Italy", code: "it", src: null };
    state().addAlly("red", italy);
    state().addAlly("red", italy);
    expect(state().scene.allies.red).toEqual([italy]);
    state().removeAlly("red", "flag-it");
    expect(state().scene.allies.red).toEqual([]);
  });
});

describe("leadFactionId", () => {
  const chain = (links: Record<string, string | null>): Faction[] =>
    Object.entries(links).map(([id, overlordId]) => ({ ...faction("red"), id, overlordId }));

  it("follows overlords to the top", () => {
    expect(leadFactionId(chain({ a: null, b: "a", c: "b" }), "c")).toBe("a");
  });

  it("stops at an overlord that does not exist", () => {
    expect(leadFactionId(chain({ b: "gone", c: "b" }), "c")).toBe("b");
  });

  it("ends on loops and unknown ids", () => {
    expect(leadFactionId(chain({ a: "b", b: "a" }), "a")).toBe("a");
    expect(leadFactionId(chain({ a: null }), "nobody")).toBe("nobody");
  });
});

describe("casualties and markers", () => {
  it("does not count leaving a field unchanged as an edit", () => {
    useWarStore.setState({ scene: sceneWith({ casualties: { red: 1234.4 } }) });
    state().setCasualties("red", 1234);
    expect(state().past).toHaveLength(0);
    state().setCasualties("red", 1235);
    expect(state().scene.casualties.red).toBe(1235);
    state().setCasualties("red", -5);
    expect(state().scene.casualties.red).toBe(0);
    expect(state().past).toHaveLength(2);
  });

  it("keeps counters within their limits", () => {
    const [id = ""] = state().addTroops([
      { factionId: null, position: [0, 0], value: 5, rotation: 200, scale: 1 },
    ]);
    expect(state().scene.troops[0]?.rotation).toBe(60);
    state().updateTroop(id, { rotation: -90.4, scale: 9, value: -3.2 });
    expect(state().scene.troops[0]).toMatchObject({ rotation: -60, scale: 2.5, value: 0 });
  });

  it("skips the undo step for live changes", () => {
    const id = state().addStamp({ kind: "tank", position: [0, 0], rotation: 0, scale: 1 });
    state().updateStamp(id, { rotation: 170 }, true);
    expect(state().past).toHaveLength(1);
    expect(state().scene.stamps[0]?.rotation).toBe(170);
    state().updateStamp(id, { rotation: 10 });
    expect(state().past).toHaveLength(2);
  });

  it("removes the marker that is selected", () => {
    const stamp = state().addStamp({ kind: "ship", position: [0, 0], rotation: 0, scale: 1 });
    state().select({ type: "stamp", id: stamp });
    state().removeMarker({ type: "stamp", id: stamp });
    expect(state().scene.stamps).toHaveLength(0);
    expect(state().selection).toBeNull();
  });
});

describe("keyframes", () => {
  it("captures the live scene and camera, one after another", () => {
    const camera = { ...DEFAULT_CAMERA, zoom: 7 };
    state().setCamera(camera);
    const first = state().captureKeyframe();
    state().setDate("later");
    const second = state().captureKeyframe();
    expect(keyframeIds()).toEqual([first, second]);
    expect(state().keyframes[1]).toMatchObject({ camera, transitionMs: DEFAULT_TRANSITION_MS });
    expect(state().keyframes[1]?.scene).toBe(state().scene);
    expect(state().activeKeyframeId).toBe(second);
    expect(state().playback).toMatchObject({ status: "stopped", position: 1 });
  });

  it("inserts after the open keyframe", () => {
    useWarStore.setState({
      keyframes: [keyframe("a"), keyframe("b"), keyframe("c")],
      activeKeyframeId: "a",
    });
    const id = state().captureKeyframe();
    expect(keyframeIds()).toEqual(["a", id, "b", "c"]);
    expect(state().playback.position).toBe(1);
  });

  it("splits the time of the segment it is captured in", () => {
    useWarStore.setState({
      keyframes: [keyframe("a", 2000), keyframe("b", 4000), keyframe("c", 5000)],
      activeKeyframeId: "b",
      playback: { status: "paused", position: 1.25, speed: 1, loop: false },
    });
    const id = state().captureKeyframe();
    expect(keyframeIds()).toEqual(["a", "b", id, "c"]);
    expect(state().keyframes.map((k) => k.transitionMs)).toEqual([2000, 1000, 3000, 5000]);
    expect(state().playback).toMatchObject({ status: "stopped", position: 2 });
  });

  it("does not split off a sliver right beside a keyframe", () => {
    useWarStore.setState({
      keyframes: [keyframe("a", 2000), keyframe("b", 2000)],
      activeKeyframeId: "a",
      playback: { status: "paused", position: 0.01, speed: 1, loop: false },
    });
    const id = state().captureKeyframe();
    expect(keyframeIds()).toEqual(["a", id, "b"]);
    expect(state().keyframes.map((k) => k.transitionMs)).toEqual([2000, DEFAULT_TRANSITION_MS, 2000]);
  });

  it("updates one keyframe and leaves the others alone", () => {
    const [a, b] = [keyframe("a"), keyframe("b")];
    useWarStore.setState({ keyframes: [a, b], activeKeyframeId: "b" });
    state().setDate("reworked");
    state().updateKeyframe("a");
    expect(state().keyframes[0]).toMatchObject({ id: "a", scene: { date: "reworked" } });
    expect(state().keyframes[1]).toBe(b);
    expect(state().activeKeyframeId).toBe("a");
  });

  it("limits transition times", () => {
    useWarStore.setState({ keyframes: [keyframe("a")] });
    state().setKeyframeTransition("a", 1);
    expect(state().keyframes[0]?.transitionMs).toBe(200);
    state().setKeyframeTransition("a", 1e9);
    expect(state().keyframes[0]?.transitionMs).toBe(30_000);
  });

  it("duplicates in place, under an id of its own", () => {
    useWarStore.setState({ keyframes: [keyframe("a"), keyframe("b")] });
    state().duplicateKeyframe("a");
    const [a, copy, b] = state().keyframes;
    expect([a?.id, b?.id]).toEqual(["a", "b"]);
    expect(copy?.id).not.toBe("a");
    expect(copy?.scene).toBe(a?.scene);
    expect(state().activeKeyframeId).toBe(copy?.id);
  });

  it("opens the neighbour of a deleted keyframe", () => {
    useWarStore.setState({
      keyframes: [keyframe("a"), keyframe("b"), keyframe("c")],
      activeKeyframeId: "b",
      playback: { status: "stopped", position: 1, speed: 1, loop: false },
    });
    state().removeKeyframe("b");
    expect(state().activeKeyframeId).toBe("c");
    state().removeKeyframe("c");
    expect(state()).toMatchObject({ activeKeyframeId: "a", playback: { position: 0 } });
    state().removeKeyframe("a");
    expect(state()).toMatchObject({ activeKeyframeId: null, playback: { position: 0 } });
    state().removeKeyframe("gone");
    expect(state().keyframes).toHaveLength(0);
  });

  it("ends playback on a delete, resting where the playhead was", () => {
    useWarStore.setState({
      keyframes: [keyframe("a"), keyframe("b"), keyframe("c")],
      activeKeyframeId: "a",
      playback: { status: "playing", position: 0.5, speed: 2, loop: true },
    });
    state().removeKeyframe("c");
    expect(state().playback).toEqual({ status: "paused", position: 0.5, speed: 2, loop: true });
    state().setPlayback({ position: 1 });
    state().removeKeyframe("b");
    expect(state().playback).toMatchObject({ status: "stopped", position: 0 });
  });

  it("moves to any index and ignores a move to the same place", () => {
    useWarStore.setState({ keyframes: [keyframe("a"), keyframe("b"), keyframe("c")] });
    state().moveKeyframe("a", 2);
    expect(keyframeIds()).toEqual(["b", "c", "a"]);
    state().moveKeyframe("a", -4);
    expect(keyframeIds()).toEqual(["a", "b", "c"]);
    const { keyframes } = state();
    state().moveKeyframe("b", 1);
    expect(state().keyframes).toBe(keyframes);
  });
});

describe("projects", () => {
  it("replaces the project but not the window around it", () => {
    state().setDate("old");
    state().captureKeyframe();
    state().setCinema(true);
    state().setBrush({ radiusKm: 999 });
    state().toast("info", "Opening");
    const loaded = project();
    state().loadProject(loaded);
    expect(state()).toMatchObject({
      projectName: "Loaded",
      scene: { date: "Loaded scene" },
      camera: { zoom: 6 },
      keyframes: [],
      activeKeyframeId: null,
      cinema: true,
      past: [],
      future: [],
    });
    expect(state().toasts).toHaveLength(1);
    expect(state().scene).toBe(loaded.scene);
  });

  it("opens on the keyframe that is the live scene", () => {
    const keyframes = [keyframe("a"), keyframe("b")];
    state().loadProject(project({ keyframes, scene: keyframes[1]?.scene }));
    expect(state().activeKeyframeId).toBe("b");
  });

  it("round-trips through export", () => {
    state().setProjectName("Winter War");
    state().addFaction({ name: "Finland" });
    state().captureKeyframe();
    const exported = state().exportProject();
    state().newProject();
    state().loadProject(exported);
    const { savedAt: _old, ...before } = exported;
    const { savedAt: _new, ...after } = state().exportProject();
    expect(after).toEqual(before);
  });

  it("starts over with three factions, leaving cinema mode", () => {
    state().removeFaction("red");
    state().captureKeyframe();
    state().setCinema(true);
    state().newProject();
    expect(factionIds()).toEqual(["red", "blue", "purple"]);
    expect(state()).toMatchObject({ cinema: false, keyframes: [], past: [] });
  });

  it("numbers every takeover, so late results can tell", () => {
    const first = state().projectEpoch;
    state().loadProject(project());
    const second = state().projectEpoch;
    state().newProject();
    expect(second).toBeGreaterThan(first);
    expect(state().projectEpoch).toBeGreaterThan(second);
    state().setDate("an ordinary edit");
    state().undo();
    expect(state().projectEpoch).toBe(second + 1);
  });

  it("shows at most three toasts", () => {
    for (let i = 0; i < 5; i += 1) state().toast("info", `Toast ${i}`);
    expect(state().toasts.map((t) => t.message)).toEqual(["Toast 2", "Toast 3", "Toast 4"]);
    state().dismissToast(state().toasts[0]?.id ?? "");
    expect(state().toasts).toHaveLength(2);
  });
});

describe("undo and the timeline", () => {
  it("steps back to the keyframe the scene belonged to", () => {
    const first = state().captureKeyframe();
    state().setDate("Jun 22, 1941");
    const second = state().captureKeyframe();
    expect(state().playback.position).toBe(1);

    state().undo();
    expect(state().activeKeyframeId).toBe(first);
    expect(state().playback.position).toBe(0);
    expect(state().scene).toBe(state().keyframes[0]?.scene);

    state().redo();
    expect(state().activeKeyframeId).toBe(second);
    expect(state().playback.position).toBe(1);
  });

  it("stays put when that keyframe has been deleted", () => {
    const first = state().captureKeyframe();
    state().setDate("Jun 22, 1941");
    const second = state().captureKeyframe();
    state().removeKeyframe(first);
    state().undo();
    expect(state().activeKeyframeId).toBe(second);
  });
});
