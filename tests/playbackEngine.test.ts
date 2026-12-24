import type { Map as MapLibreMap } from "maplibre-gl";
import type { MultiPolygon } from "geojson";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  advancePosition,
  createPlaybackEngine,
  morphStatus,
  morphStepsFor,
  positionToTime,
  timelineDuration,
  timeToPosition,
  type PlaybackController,
} from "@/lib/playbackEngine";
import { useWarStore } from "@/store/warStore";
import type { CameraPose, Keyframe, Scene, TerritoryMap } from "@/types/war";

vi.mock("@/lib/geoClient", () => ({
  getGeoClient: () => {
    throw new Error("Tests pass their own geometry client.");
  },
}));

function square(x: number): MultiPolygon {
  return {
    type: "MultiPolygon",
    coordinates: [[[[x, 0], [x + 1, 0], [x + 1, 1], [x, 0]]]],
  };
}

function scene(date: string, red: number, casualties: number): Scene {
  return {
    date,
    territories: { red: square(red) },
    casualties: { red: casualties },
    allies: {},
    troops: [],
    stamps: [],
    pip: null,
  };
}

function pose(lng: number): CameraPose {
  return { center: [lng, 0], zoom: 4, bearing: 0, pitch: 0 };
}

const FRAMES: Keyframe[] = [
  { id: "a", scene: scene("Sep 1, 1939", 0, 0), camera: pose(0), transitionMs: 1000 },
  { id: "b", scene: scene("Sep 11, 1939", 10, 1000), camera: pose(10), transitionMs: 2000 },
  { id: "c", scene: scene("Sep 21, 1939", 20, 3000), camera: pose(20), transitionMs: 500 },
];

const store = useWarStore;
const state = () => store.getState();
const position = () => state().playback.position;
const status = () => state().playback.status;

/** Lets promise chains inside the engine settle. */
const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

interface MorphCall {
  from: TerritoryMap;
  to: TerritoryMap;
  steps: number;
  finish(): TerritoryMap[];
  fail(): void;
}

let engine: PlaybackController;
let now = 0;
let frames = new Map<number, (now: number) => void>();
let calls: MorphCall[] = [];
let autoFinish = true;
let camera = pose(0);
const jumps: CameraPose[] = [];
const eases: CameraPose[] = [];

const fakeMap = {
  jumpTo: (to: CameraPose) => {
    camera = to;
    jumps.push(to);
  },
  easeTo: (to: CameraPose) => {
    camera = to;
    eases.push(to);
  },
  getCenter: () => ({ wrap: () => ({ lng: camera.center[0], lat: camera.center[1] }) }),
  getZoom: () => camera.zoom,
  getBearing: () => camera.bearing,
  getPitch: () => camera.pitch,
} as unknown as MapLibreMap;

/** Runs animation frames of `step` ms until `ms` have passed. */
function run(ms: number, step = 10): void {
  for (let elapsed = 0; elapsed < ms; elapsed += step) {
    now += step;
    const due = [...frames.values()];
    frames.clear();
    for (const callback of due) callback(now);
  }
}

/** Starts playback and runs the first frame, which only sets the clock. */
function play(): void {
  engine.play();
  run(10);
}

function load(keyframes: Keyframe[] = FRAMES, index = 0): void {
  const frame = keyframes[index];
  store.setState({
    keyframes,
    scene: frame?.scene ?? state().scene,
    activeKeyframeId: frame?.id ?? null,
    playback: { status: "stopped", position: index, speed: 1, loop: false },
  });
}

beforeEach(() => {
  now = 0;
  frames = new Map();
  calls = [];
  autoFinish = true;
  camera = pose(0);
  jumps.length = 0;
  eases.length = 0;
  let handle = 0;
  state().newProject();
  store.setState({ toasts: [] });
  engine = createPlaybackEngine({
    getMap: () => fakeMap,
    requestFrame: (callback) => {
      handle += 1;
      frames.set(handle, callback);
      return handle;
    },
    cancelFrame: (id) => frames.delete(id),
    whenIdle: (callback) => {
      let cancelled = false;
      queueMicrotask(() => !cancelled && callback());
      return () => {
        cancelled = true;
      };
    },
    getGeoClient: () => ({
      computeTransition: (from, to, steps) =>
        new Promise((resolve, reject) => {
          const states = Array.from({ length: steps }, (_, i) => ({ red: square(100 + i) }));
          const call: MorphCall = {
            from,
            to,
            steps,
            finish: () => {
              resolve(states);
              return states;
            },
            fail: () => reject(new Error("worker crashed")),
          };
          calls.push(call);
          if (autoFinish) call.finish();
        }),
    }),
  });
});

afterEach(() => {
  engine.dispose();
  vi.useRealTimers();
});

describe("timeline maths", () => {
  it("ignores the last keyframe's transition", () => {
    expect(timelineDuration(FRAMES)).toBe(3000);
    expect(timelineDuration(FRAMES.slice(0, 1))).toBe(0);
    expect(timelineDuration([])).toBe(0);
  });

  it("converts both ways", () => {
    for (const p of [0, 0.25, 1, 1.5, 2]) {
      expect(timeToPosition(FRAMES, positionToTime(FRAMES, p))).toBe(p);
    }
    expect(positionToTime(FRAMES, 1.5)).toBe(2000);
    expect(timeToPosition(FRAMES, 99_999)).toBe(2);
    expect(timeToPosition(FRAMES, -5)).toBe(0);
    expect(timeToPosition([], 5)).toBe(0);
  });

  it("crosses several keyframes in one step and reports what is left", () => {
    expect(advancePosition(FRAMES, 0, 2000)).toEqual({ position: 1.5, leftoverMs: 0 });
    expect(advancePosition(FRAMES, 1.5, 1300)).toEqual({ position: 2, leftoverMs: 300 });
  });

  it("scales morph states with the transition", () => {
    expect(morphStepsFor(1000)).toBe(14);
    expect(morphStepsFor(200)).toBe(4);
    expect(morphStepsFor(30_000)).toBe(36);
  });
});

describe("playing", () => {
  it("advances with the clock and the speed", () => {
    load();
    play();
    run(500);
    expect(position()).toBeCloseTo(0.5, 5);
    expect(state().scene.date).toBe("Sep 6, 1939");
    expect(state().scene.casualties.red).toBe(500);
    state().setPlayback({ speed: 4 });
    run(250);
    expect(position()).toBeCloseTo(1.25, 5);
    expect(state().activeKeyframeId).toBe("b");
  });

  it("does not skip ahead after a long gap", () => {
    load();
    play();
    run(5000, 5000);
    expect(position()).toBeCloseTo(0.2, 5);
  });

  it("holds on the last keyframe, then stops there with its own scene", () => {
    load();
    play();
    run(3000);
    expect(position()).toBe(2);
    expect(status()).toBe("playing");
    run(1000);
    expect(status()).toBe("stopped");
    expect(state().scene).toBe(FRAMES[2]?.scene);
    expect(state().activeKeyframeId).toBe("c");
    expect(frames.size).toBe(0);
  });

  it("restarts from the beginning when it is at the end", () => {
    load(FRAMES, 2);
    engine.play();
    expect(position()).toBe(0);
    expect(status()).toBe("playing");
  });

  it("loops", () => {
    load();
    state().setPlayback({ loop: true });
    play();
    run(3000 + 1000);
    expect(status()).toBe("playing");
    expect(position()).toBeLessThan(0.2);
  });

  it("needs two keyframes", () => {
    load(FRAMES.slice(0, 1));
    engine.play();
    expect(status()).toBe("stopped");
    expect(state().toasts).toHaveLength(1);
  });

  it("never starts during a stroke", () => {
    load();
    store.setState({ isPainting: true });
    engine.play();
    expect(status()).toBe("stopped");
  });
});

describe("pausing and edits", () => {
  it("leaves the in-between scene live", () => {
    load();
    play();
    run(500);
    const live = state().scene;
    engine.pause();
    expect(status()).toBe("paused");
    expect(state().scene).toBe(live);
    expect(position()).toBeCloseTo(0.5, 5);
    expect(frames.size).toBe(0);
  });

  it("resumes from where it paused", () => {
    load();
    play();
    run(500);
    engine.toggle();
    engine.toggle();
    expect(position()).toBeCloseTo(0.5, 5);
    run(10);
    run(100);
    expect(position()).toBeCloseTo(0.6, 5);
  });

  it("pauses the moment a stroke begins", () => {
    load();
    play();
    run(300);
    const live = state().scene;
    state().beginStroke();
    expect(status()).toBe("paused");
    run(100);
    expect(state().scene).toBe(live);
  });

  it("pauses rather than overwrite an edit made while playing", () => {
    load();
    play();
    run(300);
    state().setDate("My date");
    run(50);
    expect(status()).toBe("paused");
    expect(state().scene.date).toBe("My date");
  });

  it("puts unsaved edits on the undo stack before replacing them", () => {
    load();
    state().setDate("Edited");
    const edited = state().scene;
    const depth = state().past.length;
    engine.play();
    expect(state().past).toHaveLength(depth + 1);
    engine.pause();
    state().undo();
    expect(state().scene).toBe(edited);
  });

  it("does not save the same scene for undo twice", () => {
    load();
    state().checkpoint();
    const [, second, third] = FRAMES;
    // Deleting the open keyframe: its scene was just put on the stack by the timeline.
    store.setState({ keyframes: second && third ? [second, third] : [] });
    engine.open("b");
    expect(state().past).toHaveLength(1);
    state().undo();
    expect(state().scene).toBe(FRAMES[0]?.scene);
  });

  it("adds nothing to the undo stack when there is nothing to lose", () => {
    load();
    play();
    run(300);
    engine.pause();
    engine.play();
    engine.seek(1.2);
    engine.seek(2);
    engine.open("a");
    engine.next();
    expect(state().past).toHaveLength(0);
  });

  it("stops quietly when a keyframe is captured or a project loads", () => {
    load();
    play();
    run(300);
    state().captureKeyframe();
    run(50);
    expect(status()).toBe("stopped");
    expect(state().keyframes.map((k) => k.scene.date)).toEqual([
      "Sep 1, 1939",
      "Sep 4, 1939",
      "Sep 11, 1939",
      "Sep 21, 1939",
    ]);
    expect(frames.size).toBe(0);
  });
});

describe("moving the playhead", () => {
  it("clamps and shows the scene at that point", () => {
    load();
    engine.seek(99);
    expect(position()).toBe(2);
    expect(state().scene).toBe(FRAMES[2]?.scene);
    expect(status()).toBe("stopped");
    engine.seek(0.5);
    expect(status()).toBe("paused");
    expect(state().scene.date).toBe("Sep 6, 1939");
    engine.seek(Number.NaN);
    expect(position()).toBe(0.5);
  });

  it("steps to neighbouring keyframes", () => {
    load();
    engine.seek(1.5);
    engine.previous();
    expect(position()).toBe(1);
    engine.previous();
    expect(position()).toBe(0);
    engine.previous();
    expect(position()).toBe(0);
    engine.next();
    expect(position()).toBe(1);
    expect(state().activeKeyframeId).toBe("b");
  });

  it("keeps playing after a jump", () => {
    load();
    play();
    engine.next();
    expect(status()).toBe("playing");
    expect(position()).toBe(1);
    run(110);
    engine.previous();
    expect(position()).toBe(0);
  });

  it("goes back to the start on stop, and leaves a stopped timeline alone", () => {
    load();
    engine.seek(1.5);
    engine.stop();
    expect(position()).toBe(0);
    state().setDate("Edited");
    engine.stop();
    expect(state().scene.date).toBe("Edited");
  });

  it("clears the selection, which may not exist in the next scene", () => {
    load();
    state().select({ type: "troop", id: "x" });
    engine.seek(1);
    expect(state().selection).toBeNull();
  });
});

describe("camera", () => {
  it("follows the keyframe poses", () => {
    load();
    play();
    run(500);
    expect(camera.center[0]).toBeCloseTo(5, 1);
    run(2600);
    expect(camera.center[0]).toBeCloseTo(20, 5);
  });

  it("stays put when following is off", () => {
    load();
    state().setSettings({ followCamera: false });
    play();
    run(500);
    engine.open("c");
    expect(jumps).toHaveLength(0);
    expect(eases).toHaveLength(0);
  });

  it("glides from the current view instead of cutting", () => {
    load();
    camera = pose(-40);
    play();
    run(20);
    expect(camera.center[0]).toBeLessThan(-30);
    run(500);
    expect(camera.center[0]).toBeGreaterThan(0);
  });

  it("eases to a keyframe that is opened", () => {
    load();
    engine.open("c");
    expect(eases).toHaveLength(1);
    expect(camera.center[0]).toBe(20);
  });

  it("does not touch the camera while the pose is constant", () => {
    const still = FRAMES.map((k) => ({ ...k, camera: pose(0) }));
    load(still);
    play();
    run(800);
    expect(jumps.length).toBeLessThanOrEqual(1);
  });
});

describe("fronts", () => {
  it("plays the prepared states in order, by stable reference", async () => {
    load();
    engine.play();
    await settle();
    run(10);
    const seen: TerritoryMap[] = [];
    while (position() < 1) {
      const { territories } = state().scene;
      if (seen.at(-1) !== territories) seen.push(territories);
      run(10);
    }
    // The opening state, then all 14 in-between states, each exactly once.
    expect(seen).toHaveLength(15);
    expect(seen[0]).toBe(FRAMES[0]?.scene.territories);
    expect(new Set(seen).size).toBe(15);
    expect(state().scene.territories).toBe(FRAMES[1]?.scene.territories);
  });

  it("computes the segment at the playhead first", async () => {
    autoFinish = false;
    load();
    engine.seek(1.2);
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.from).toBe(FRAMES[1]?.scene.territories);
    calls[0]?.finish();
    await settle();
    expect(calls[1]?.from).toBe(FRAMES[0]?.scene.territories);
  });

  it("cuts halfway when the states are late, and never rewinds", async () => {
    autoFinish = false;
    load();
    play();
    run(400);
    expect(state().scene.territories).toBe(FRAMES[0]?.scene.territories);
    run(200);
    expect(state().scene.territories).toBe(FRAMES[1]?.scene.territories);
    calls[0]?.finish();
    await settle();
    run(100);
    expect(state().scene.territories).toBe(FRAMES[1]?.scene.territories);
  });

  it("joins in as soon as the states arrive before the halfway point", async () => {
    autoFinish = false;
    load();
    play();
    run(300);
    const states = calls[0]?.finish();
    await settle();
    run(10);
    expect(states).toContain(state().scene.territories);
  });

  it("redraws a paused in-between frame when its states arrive", async () => {
    autoFinish = false;
    load();
    engine.seek(0.3);
    await settle();
    expect(state().scene.territories).toBe(FRAMES[0]?.scene.territories);
    const states = calls[0]?.finish();
    await settle();
    expect(states).toContain(state().scene.territories);
    expect(status()).toBe("paused");
  });

  it("survives a failing worker", async () => {
    autoFinish = false;
    load();
    play();
    calls[0]?.fail();
    await settle();
    run(600);
    expect(state().scene.territories).toBe(FRAMES[1]?.scene.territories);
    expect(status()).toBe("playing");
  });

  it("asks for nothing when shapes are shared or morphing is off", async () => {
    const [a, b] = FRAMES;
    if (!a || !b) throw new Error("missing fixtures");
    load([a, { ...b, scene: { ...b.scene, territories: { ...a.scene.territories } } }]);
    play();
    await settle();
    expect(calls).toHaveLength(0);
    engine.pause();
    state().setSettings({ morphFronts: false });
    load();
    play();
    await settle();
    expect(calls).toHaveLength(0);
  });

  it("reuses what it has computed", async () => {
    load();
    engine.play();
    await settle();
    expect(calls).toHaveLength(2);
    engine.pause();
    engine.play();
    await settle();
    expect(calls).toHaveLength(2);
  });
});

describe("watching the timeline", () => {
  it("prepares fronts in the background and reports progress", async () => {
    vi.useFakeTimers();
    autoFinish = false;
    const unwatch = engine.watch();
    load();
    await vi.advanceTimersByTimeAsync(600);
    expect(calls).toHaveLength(1);
    expect(morphStatus.getState()).toEqual({ total: 2, ready: 0, busy: true });
    calls[0]?.finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(morphStatus.getState()).toEqual({ total: 2, ready: 1, busy: true });
    calls[1]?.finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(morphStatus.getState()).toEqual({ total: 2, ready: 2, busy: false });
    unwatch();
  });

  it("waits for a stroke to finish", async () => {
    vi.useFakeTimers();
    const unwatch = engine.watch();
    load();
    state().beginStroke();
    await vi.advanceTimersByTimeAsync(2000);
    expect(calls).toHaveLength(0);
    state().endStroke();
    await vi.advanceTimersByTimeAsync(2000);
    expect(calls).toHaveLength(2);
    unwatch();
  });

  it("keeps the playhead on the open keyframe", () => {
    const unwatch = engine.watch();
    load(FRAMES, 1);
    state().moveKeyframe("b", 0);
    expect(position()).toBe(0);
    state().duplicateKeyframe("c");
    expect(position()).toBe(3);
    unwatch();
    state().moveKeyframe("b", 3);
    expect(position()).toBe(3);
  });

  it("can be disposed and used again", async () => {
    load();
    play();
    await settle();
    engine.dispose();
    expect(status()).not.toBe("playing");
    expect(frames.size).toBe(0);
    play();
    await settle();
    run(100);
    expect(status()).toBe("playing");
  });
});
