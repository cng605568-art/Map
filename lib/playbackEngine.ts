import type { Map as MapLibreMap } from "maplibre-gl";
import { createStore } from "zustand/vanilla";
import { poseToMapCamera, readPose } from "@/components/map/tools/stageFraming";
import { EMPTY_SCENE } from "@/lib/constants";
import { filmOf } from "@/lib/conquest/films";
import { pacedShare } from "@/lib/conquest/pace";
import { type AdvanceFrame, conquestStage } from "@/lib/conquest/stage";
import type { AdvanceFilm, WarFilm } from "@/lib/conquest/types";
import { WarReel } from "@/lib/conquest/watch";
import { getGeoClient } from "@/lib/geoClient";
import { interpolateCamera, interpolateScene, isSamePose } from "@/lib/interpolate";
import { clamp } from "@/lib/utils";
import { useMapStore } from "@/store/mapStore";
import { useWarStore } from "@/store/warStore";
import type {
  CameraPose,
  GeoClient,
  Keyframe,
  PlaybackStatus,
  Scene,
  TerritoryMap,
} from "@/types/war";

/*
 * Plays keyframes back by writing in-between scenes into the store. No React:
 * playback has to survive the timeline unmounting, which is what happens when
 * the user presses H to record in cinema mode.
 */

/** Longer gaps (a hidden tab, a stalled frame) hold playback back instead of skipping ahead. */
const MAX_FRAME_MS = 200;
const END_HOLD_MS = 900;
/** Glide from wherever the user was looking to the first pose of the shot. */
const LEAD_IN_MS = 450;
const OPEN_MS = 700;
const PREVIOUS_GRACE_MS = 500;

const MORPH_STATES_PER_SECOND = 14;
/** With a film to watch, shapes are only for pausing in between and for the counters. */
const FILMED_STATES_PER_SECOND = 5;
const MORPH_STATES_MIN = 4;
const MORPH_STATES_MAX = 36;
const PREPARE_DELAY_MS = 500;
/** Roughly 160 MB of coordinates, so a long timeline cannot exhaust a small machine. */
const MORPH_CACHE_POSITIONS = 4_000_000;

/* ------------------------------------------------------------------ */
/* Timeline maths: position (keyframe index, fractional) <-> time at 1x */
/* ------------------------------------------------------------------ */

export function timelineDuration(keyframes: readonly Keyframe[]): number {
  return positionToTime(keyframes, keyframes.length - 1);
}

export function positionToTime(keyframes: readonly Keyframe[], position: number): number {
  let time = 0;
  for (let i = 0; i < keyframes.length - 1 && i < position; i++) {
    time += (keyframes[i]?.transitionMs ?? 0) * Math.min(1, position - i);
  }
  return time;
}

export function timeToPosition(keyframes: readonly Keyframe[], time: number): number {
  let left = Math.max(0, time);
  for (let i = 0; i < keyframes.length - 1; i++) {
    const duration = keyframes[i]?.transitionMs ?? 0;
    // Frame times add up with rounding crumbs; landing on a keyframe must be exact.
    if (duration - left > 1e-6) return i + left / duration;
    left = Math.max(0, left - duration);
  }
  return Math.max(0, keyframes.length - 1);
}

/** Moves along the timeline; `leftoverMs` is what did not fit before the end. */
export function advancePosition(
  keyframes: readonly Keyframe[],
  position: number,
  elapsedMs: number,
): { position: number; leftoverMs: number } {
  const time = positionToTime(keyframes, position) + elapsedMs;
  return {
    position: timeToPosition(keyframes, time),
    leftoverMs: Math.max(0, time - timelineDuration(keyframes)),
  };
}

export function morphStepsFor(transitionMs: number, isFilmed = false): number {
  const perSecond = isFilmed ? FILMED_STATES_PER_SECOND : MORPH_STATES_PER_SECOND;
  const wanted = Math.round((transitionMs / 1000) * perSecond);
  return clamp(wanted, MORPH_STATES_MIN, MORPH_STATES_MAX);
}

/* ------------------------------------------------------------------ */
/* Morph cache                                                         */
/* ------------------------------------------------------------------ */

export interface MorphStatus {
  /** Segments of the timeline whose fronts move. */
  total: number;
  /** How many of those have their in-between states computed. */
  ready: number;
  /** Whether the rest are being computed right now. */
  busy: boolean;
}

/** For the small "Preparing fronts" note in the timeline. */
export const morphStatus = createStore<MorphStatus>()(() => ({ total: 0, ready: 0, busy: false }));

interface Segment {
  from: TerritoryMap;
  to: TerritoryMap;
  steps: number;
}

interface Morph {
  /** Empty when the geometry engine failed on this pair. */
  states: TerritoryMap[];
  steps: number;
  /** Coordinates held, counting shared shapes once. */
  size: number;
}

function hasSameShapes(a: TerritoryMap, b: TerritoryMap): boolean {
  if (a === b) return true;
  return Object.keys({ ...a, ...b }).every((id) => (a[id] ?? null) === (b[id] ?? null));
}

function countPositions(states: readonly TerritoryMap[]): number {
  const shapes = new Set(states.flatMap((state) => Object.values(state)));
  let count = 0;
  for (const shape of shapes) {
    for (const polygon of shape?.coordinates ?? []) {
      for (const ring of polygon) count += ring.length;
    }
  }
  return count;
}

/** The same for a film: about as much memory as this many coordinates. */
function filmSize(film: AdvanceFilm | null): number {
  if (!film) return 0;
  const lands = [...film.still, ...film.moving];
  const corners = lands.reduce(
    (sum, { mesh }) => sum + mesh.points.length + mesh.triangles.length,
    0,
  );
  const samples = film.fields.reduce((sum, field) => sum + field.value.length, 0);
  return Math.ceil((corners + samples) / 10);
}

interface MorphCacheOptions {
  compute(segment: Segment): Promise<TerritoryMap[]>;
  whenIdle(callback: () => void): () => void;
  /** Results take main-thread time to receive, so nothing starts mid-stroke. */
  isPainting(): boolean;
  onChange(): void;
}

/** Computes one segment at a time, most urgent first, and keeps the recently used ones. */
class MorphCache {
  private readonly ids = new WeakMap<TerritoryMap, number>();
  private lastId = 0;
  /** Insertion order doubles as recency. */
  private readonly morphs = new Map<string, Morph>();
  private size = 0;
  private queue: Segment[] = [];
  private urgent = 0;
  private running = false;
  private skipIdle: (() => void) | null = null;
  private epoch = 0;

  constructor(private readonly options: MorphCacheOptions) {}

  get busy(): boolean {
    return this.running || this.queue.length > 0;
  }

  private keyOf({ from, to }: Pick<Segment, "from" | "to">): string {
    const idOf = (map: TerritoryMap) => {
      const known = this.ids.get(map);
      if (known !== undefined) return known;
      this.lastId += 1;
      this.ids.set(map, this.lastId);
      return this.lastId;
    };
    return `${idOf(from)}>${idOf(to)}`;
  }

  get(segment: Pick<Segment, "from" | "to">): TerritoryMap[] | undefined {
    const key = this.keyOf(segment);
    const morph = this.morphs.get(key);
    if (!morph) return undefined;
    this.morphs.delete(key);
    this.morphs.set(key, morph);
    return morph.states;
  }

  has(segment: Segment): boolean {
    const morph = this.morphs.get(this.keyOf(segment));
    // A much longer transition than the one it was made for deserves a smoother morph.
    return morph !== undefined && (morph.states.length === 0 || morph.steps >= segment.steps * 0.6);
  }

  /** Replaces the work list. The first `urgent` segments are about to be on screen. */
  want(segments: readonly Segment[], urgent: number): void {
    const missing = segments.filter((segment) => !this.has(segment));
    this.urgent = segments.slice(0, urgent).filter((segment) => missing.includes(segment)).length;
    this.queue = missing;
    if (this.urgent > 0) this.skipIdle?.();
    void this.run();
  }

  forgetFailures(): void {
    for (const [key, morph] of this.morphs) if (morph.states.length === 0) this.morphs.delete(key);
  }

  /** Drops everything that is not part of the given segments. */
  keepOnly(segments: readonly Segment[]): void {
    const keep = new Set(segments.map((segment) => this.keyOf(segment)));
    for (const key of [...this.morphs.keys()]) if (!keep.has(key)) this.remove(key);
  }

  clear(): void {
    this.epoch += 1;
    this.queue = [];
    this.morphs.clear();
    this.size = 0;
    this.skipIdle?.();
  }

  private remove(key: string): void {
    this.size -= this.morphs.get(key)?.size ?? 0;
    this.morphs.delete(key);
  }

  private keep(segment: Segment, states: TerritoryMap[]): void {
    const key = this.keyOf(segment);
    this.remove(key);
    const size = countPositions(states) + filmSize(filmOf(states));
    this.morphs.set(key, { states, steps: segment.steps, size });
    this.size += size;
    for (const old of [...this.morphs.keys()]) {
      if (this.size <= MORPH_CACHE_POSITIONS || old === key) break;
      this.remove(old);
    }
  }

  private idle(): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        cancel();
        this.skipIdle = null;
        resolve();
      };
      const cancel = this.options.whenIdle(done);
      this.skipIdle = done;
    });
  }

  private async run(): Promise<void> {
    if (this.running) return;
    this.running = true;
    while (this.queue.length > 0) {
      if (this.urgent === 0) await this.idle();
      const isFull = this.size >= MORPH_CACHE_POSITIONS;
      // Working ahead must not push out what is already prepared.
      if (this.urgent === 0 && (isFull || this.options.isPainting())) this.queue = [];
      const segment = this.queue.shift();
      if (!segment) break;
      this.urgent = Math.max(0, this.urgent - 1);
      const epoch = this.epoch;
      this.options.onChange();
      let states: TerritoryMap[] = [];
      try {
        states = await this.options.compute(segment);
      } catch {
        // Kept as an empty morph: this segment cuts halfway instead of retrying every frame.
      }
      if (epoch === this.epoch) this.keep(segment, states);
    }
    this.running = false;
    this.options.onChange();
  }
}

/* ------------------------------------------------------------------ */
/* Engine                                                              */
/* ------------------------------------------------------------------ */

export interface PlaybackDeps {
  getMap(): MapLibreMap | null;
  getGeoClient(): Pick<GeoClient, "computeTransition">;
  requestFrame(callback: (now: number) => void): number;
  cancelFrame(handle: number): void;
  whenIdle(callback: () => void): () => void;
}

/** Something shown in between, for which the timeline stands still. */
export interface Interludes {
  /** Where on the timeline, in order. */
  readonly positions: readonly number[];
  /** Returns false when there is nothing to show after all. */
  begin(index: number): boolean;
  /** Called for every frame with the time that has passed at this speed. False ends it. */
  advance(elapsedMs: number, speed: number): boolean;
  /** Playback was paused in the middle of it. `advance` takes it up again. */
  hold(): void;
  end(): void;
  /** Where the camera is meanwhile, for a map that would be at `pose`. */
  poseAt(pose: CameraPose): CameraPose;
}

export interface PlaybackController {
  play(): void;
  /** Leaves the in-between scene live, ready to be edited or captured. */
  pause(): void;
  toggle(): void;
  /** Ends playback and goes back to the first keyframe. Does nothing when already stopped. */
  stop(): void;
  /** Float keyframe index. Keeps playing from there when it was playing. */
  seek(position: number): void;
  /** Shows one moment as playback would, without starting the clock. For making a video. */
  showFrame(position: number): void;
  next(): void;
  previous(): void;
  /** Loads a keyframe for editing and eases the camera to its pose. */
  open(keyframeId: string): void;
  /**
   * Gives the keyframes now in the store a film of their own, which knows every moment
   * between them. It is dropped as soon as the keyframes change.
   */
  setFilm(film: WarFilm | null): void;
  /** What playback stops for on the way through the keyframes now in the store. */
  setInterludes(interludes: Interludes | null): void;
  /** Goes on with the timeline. */
  skipInterlude(): void;
  /** Prepares fronts in the background as keyframes change. Returns a cleanup. */
  watch(): () => void;
  /** Stops everything and frees the prepared fronts. Usable again afterwards. */
  dispose(): void;
}

const browserDeps: PlaybackDeps = {
  getMap: () => useMapStore.getState().map,
  getGeoClient: () => getGeoClient(),
  requestFrame: (callback) => requestAnimationFrame(callback),
  cancelFrame: (handle) => cancelAnimationFrame(handle),
  whenIdle: (callback) => {
    // Safari has no requestIdleCallback.
    if (typeof window.requestIdleCallback !== "function") {
      const timer = window.setTimeout(callback, 80);
      return () => window.clearTimeout(timer);
    }
    const handle = window.requestIdleCallback(callback, { timeout: 1000 });
    return () => window.cancelIdleCallback(handle);
  },
};

export function createPlaybackEngine(overrides: Partial<PlaybackDeps> = {}): PlaybackController {
  const deps: PlaybackDeps = { ...browserDeps, ...overrides };
  const store = useWarStore;

  let frame: number | null = null;
  let lastTick: number | null = null;
  let holdLeftMs = 0;
  /** The last scene written here. Anything else in the store is the user's edit. */
  let shown: Scene | null = null;
  let shownPose: CameraPose | null = null;
  let leadIn: { from: CameraPose; elapsedMs: number } | null = null;
  /** The target whose fronts were already shown early, so its morph must not rewind them. */
  let cutTo: TerritoryMap | null = null;
  let unsubscribePainting: (() => void) | null = null;
  let prepareTimer: ReturnType<typeof setTimeout> | null = null;
  let screening: { reel: WarReel; keyframes: readonly Keyframe[] } | null = null;
  let programme: { interludes: Interludes; keyframes: readonly Keyframe[] } | null = null;
  /** Whether an interlude is on, running or held. */
  let isAside = false;

  const morphs = new MorphCache({
    compute: ({ from, to, steps }) => deps.getGeoClient().computeTransition(from, to, steps),
    whenIdle: deps.whenIdle,
    isPainting: () => store.getState().isPainting,
    onChange: () => {
      publishMorphStatus();
      refresh();
    },
  });

  /** The film of the war on show, if there is one and something to draw it with. */
  function reel(): WarReel | null {
    if (!screening || !conquestStage.getState().isReady) return null;
    return screening.keyframes === store.getState().keyframes ? screening.reel : null;
  }

  function setFilm(film: WarFilm | null): void {
    screening = film && { reel: new WarReel(film), keyframes: store.getState().keyframes };
  }

  /* ------------------------ interludes ------------------------ */

  function setInterludes(interludes: Interludes | null): void {
    skipInterlude();
    programme = interludes && { interludes, keyframes: store.getState().keyframes };
  }

  function endInterlude(): void {
    if (!isAside) return;
    isAside = false;
    shownPose = null;
    programme?.interludes.end();
  }

  /** The first interlude after one position, up to and including another. */
  function interludeBetween(from: number, to: number): number {
    if (!programme || programme.keyframes !== store.getState().keyframes) return -1;
    return programme.interludes.positions.findIndex((at) => at > from && at <= to);
  }

  /** The timeline moves on with the next frame, from where it stopped. */
  function skipInterlude(): void {
    if (!isAside) return;
    endInterlude();
    // Also while paused, or the map would stay down where the interlude took it.
    moveCamera(store.getState().playback.position);
  }

  /* -------------------------- fronts -------------------------- */

  function movingSegments(startAt = 0): Segment[] {
    const { keyframes, settings } = store.getState();
    if (!settings.morphFronts || reel()) return [];
    const segments: Segment[] = [];
    const count = Math.max(0, keyframes.length - 1);
    for (let n = 0; n < count; n++) {
      const i = (startAt + n) % count;
      const from = keyframes[i];
      const to = keyframes[i + 1];
      if (!from || !to || hasSameShapes(from.scene.territories, to.scene.territories)) continue;
      segments.push({
        from: from.scene.territories,
        to: to.scene.territories,
        steps: morphStepsFor(from.transitionMs, conquestStage.getState().isReady),
      });
    }
    return segments;
  }

  function publishMorphStatus(): void {
    const segments = movingSegments();
    const ready = segments.filter((segment) => morphs.has(segment)).length;
    const busy = morphs.busy && ready < segments.length;
    const now = morphStatus.getState();
    if (now.total !== segments.length || now.ready !== ready || now.busy !== busy) {
      morphStatus.setState({ total: segments.length, ready, busy });
    }
  }

  /** Orders the work from the playhead on, wrapping round so everything gets its turn. */
  function prepareFronts(): void {
    const { playback, isPainting } = store.getState();
    const segments = movingSegments(Math.floor(playback.position));
    morphs.keepOnly(segments);
    const urgent = playback.status === "stopped" ? 0 : 2;
    if (!isPainting || urgent > 0) morphs.want(segments, urgent);
    publishMorphStatus();
  }

  function schedulePrepare(): void {
    if (prepareTimer !== null) clearTimeout(prepareTimer);
    prepareTimer = setTimeout(() => {
      prepareTimer = null;
      prepareFronts();
    }, PREPARE_DELAY_MS);
  }

  /** `pace` is how far the fronts are, which is not quite the same as the time `t`. */
  function territoriesAt(from: Keyframe, to: Keyframe, t: number, pace: number): TerritoryMap {
    const { settings, playback } = store.getState();
    const a = from.scene.territories;
    const b = to.scene.territories;
    if (hasSameShapes(a, b) || reel()) return a;
    if (playback.status !== "playing" || t < 0.5) cutTo = null;
    if (settings.morphFronts && cutTo !== b) {
      const states = morphs.get({ from: a, to: b });
      if (states && states.length > 0) {
        const index = Math.floor(pace * (states.length + 1));
        return index === 0 ? a : (states[index - 1] ?? b);
      }
    }
    if (t < 0.5) return a;
    if (playback.status === "playing") cutTo = b;
    return b;
  }

  /** The film of the transition that starts at a keyframe, once it is ready. */
  function advanceAt(index: number): { film: AdvanceFilm; seconds: number } | null {
    const { keyframes } = store.getState();
    const from = keyframes[index];
    const to = keyframes[index + 1];
    if (!from || !to) return null;
    const film = filmOf(morphs.get({ from: from.scene.territories, to: to.scene.territories }));
    return film && { film, seconds: from.transitionMs / 1000 };
  }

  /** What to draw between two keyframes. Null leaves it to the ordinary layers. */
  function advanceFrame(position: number, status: PlaybackStatus): AdvanceFrame | null {
    const { keyframes, settings } = store.getState();
    if (!settings.morphFronts || !conquestStage.getState().isReady) return null;
    if (status !== "playing" && Number.isInteger(position)) return null;
    let index = Math.min(Math.floor(position), keyframes.length - 2);
    let t = position - index;
    // Where nothing moves, the end of the last advance looks just the same.
    while (index > 0 && stands(index)) {
      index -= 1;
      t = 1;
    }
    if (stands(index)) return null;
    const now = advanceAt(index);
    if (!now) return null;
    return { ...now, t: pacedShare(keyframes, index, t), previous: advanceAt(index - 1) };
  }

  function stands(index: number): boolean {
    const { keyframes } = store.getState();
    const from = keyframes[index]?.scene.territories;
    const to = keyframes[index + 1]?.scene.territories;
    return !from || !to || hasSameShapes(from, to);
  }

  /* -------------------------- drawing -------------------------- */

  function locate(position: number): { from?: Keyframe; to?: Keyframe; t: number } {
    const { keyframes } = store.getState();
    const index = clamp(Math.floor(position), 0, Math.max(0, keyframes.length - 1));
    return { from: keyframes[index], to: keyframes[index + 1], t: position - index };
  }

  function render(position: number, status: PlaybackStatus): void {
    const { from, to, t } = locate(position);
    if (!from) return;
    const { playback, activeKeyframeId, showScene } = store.getState();
    if (
      playback.position !== position ||
      playback.status !== status ||
      activeKeyframeId !== from.id
    ) {
      store.setState({
        // Capturing now must insert right after the keyframe the playhead has passed.
        activeKeyframeId: from.id,
        playback: { ...playback, position, status },
      });
    }
    const pace = pacedShare(store.getState().keyframes, Math.floor(position), t);
    let scene =
      to && t > 0
        ? interpolateScene(from.scene, to.scene, t, territoriesAt(from, to, t, pace), pace)
        : from.scene;
    const film = reel();
    if (film) scene = { ...scene, ...film.markersAt(position) };
    shown = scene;
    if (scene !== store.getState().scene) showScene(scene);
    // After the store, so that whoever listens finds the two in agreement.
    const frame = film ? film.frameAt(position) : advanceFrame(position, status);
    if (frame) conquestStage.setState({ frame, standsFor: scene.territories });
    // The last picture stays up until the ordinary layers have caught up.
    else if (conquestStage.getState().standsFor) conquestStage.setState({ standsFor: null });
  }

  /** Fronts became ready, or a setting changed, while resting between two keyframes. */
  function refresh(): void {
    const { playback, scene } = store.getState();
    if (playback.status !== "paused" || scene !== shown) return;
    render(playback.position, "paused");
  }

  function poseAt(position: number): CameraPose | null {
    const { from, to, t } = locate(position);
    if (!from) return null;
    const film = reel();
    if (film) return film.poseAt(position);
    return to ? interpolateCamera(from.camera, to.camera, t) : from.camera;
  }

  function moveCamera(position: number, elapsedMs = 0): void {
    const map = deps.getMap();
    let pose = poseAt(position);
    if (!map || !pose || !store.getState().settings.followCamera) return;
    if (leadIn) {
      leadIn.elapsedMs += elapsedMs;
      if (leadIn.elapsedMs >= LEAD_IN_MS) leadIn = null;
      else pose = interpolateCamera(leadIn.from, pose, leadIn.elapsedMs / LEAD_IN_MS);
    }
    if (isAside && programme) pose = programme.interludes.poseAt(pose);
    if (shownPose && isSamePose(pose, shownPose)) return;
    shownPose = pose;
    map.jumpTo(poseToMapCamera(pose));
  }

  function easeCamera(position: number): void {
    const map = deps.getMap();
    const pose = poseAt(position);
    if (!map || !pose || !store.getState().settings.followCamera) return;
    shownPose = null;
    map.easeTo({ ...poseToMapCamera(pose), duration: OPEN_MS });
  }

  /* -------------------------- clock -------------------------- */

  function halt(): void {
    if (frame !== null) deps.cancelFrame(frame);
    frame = null;
    lastTick = null;
    holdLeftMs = 0;
    leadIn = null;
    cutTo = null;
    unsubscribePainting?.();
    unsubscribePainting = null;
  }

  function schedule(): void {
    frame = deps.requestFrame(tick);
  }

  function tick(now: number): void {
    frame = null;
    const { playback, keyframes, scene } = store.getState();
    // Capturing, opening or loading something ends playback from the store's side.
    if (playback.status !== "playing") {
      if (isAside) programme?.interludes.hold();
      halt();
      return;
    }
    if (scene !== shown) {
      // The user changed something mid-flight: stop here rather than overwrite it.
      pause();
      return;
    }
    const elapsed = lastTick === null ? 0 : clamp(now - lastTick, 0, MAX_FRAME_MS);
    lastTick = now;
    const last = keyframes.length - 1;
    let { position } = playback;

    if (isAside && programme) {
      if (!programme.interludes.advance(elapsed * playback.speed, playback.speed)) endInterlude();
    } else if (holdLeftMs > 0) {
      holdLeftMs -= elapsed;
      if (holdLeftMs <= 0) {
        if (!playback.loop) {
          halt();
          render(last, "stopped");
          return;
        }
        position = 0;
        cutTo = null;
        render(position, "playing");
        prepareFronts();
      }
    } else {
      const next = advancePosition(keyframes, position, elapsed * playback.speed);
      const interlude = interludeBetween(position, next.position);
      if (interlude !== -1 && programme?.interludes.begin(interlude)) {
        isAside = true;
        next.position = programme.interludes.positions[interlude] ?? next.position;
      }
      const entersSegment = Math.floor(next.position) !== Math.floor(position);
      position = next.position;
      render(position, "playing");
      if (position >= last)
        holdLeftMs = Math.max(1, END_HOLD_MS - next.leftoverMs / playback.speed);
      else if (entersSegment) prepareFronts();
    }
    moveCamera(position, elapsed);
    schedule();
  }

  /** Keeps unsaved edits reachable through Undo before a keyframe replaces them. */
  function protectEdits(): void {
    const { scene, keyframes, past, checkpoint } = store.getState();
    if (scene === shown || scene === EMPTY_SCENE) return;
    if (keyframes.some((keyframe) => keyframe.scene === scene)) return;
    // Already there: a second copy would make one press of Undo do nothing.
    if (past[past.length - 1]?.scene === scene) return;
    checkpoint();
  }

  /** Shared by every jump. Returns the clamped position, or null when jumping is impossible. */
  function goTo(position: number): number | null {
    const { keyframes, isPainting, selection, playback, select } = store.getState();
    if (keyframes.length === 0 || isPainting || !Number.isFinite(position)) return null;
    protectEdits();
    if (selection) select(null);
    const target = clamp(position, 0, keyframes.length - 1);
    const playing = playback.status === "playing";
    endInterlude();
    holdLeftMs = 0;
    leadIn = null;
    cutTo = null;
    render(target, playing ? "playing" : Number.isInteger(target) ? "stopped" : "paused");
    if (playing || !Number.isInteger(target)) prepareFronts();
    return target;
  }

  /* -------------------------- transport -------------------------- */

  function play(): void {
    const { playback, keyframes, isPainting, selection, select, toast, scene } = store.getState();
    if (playback.status === "playing" || isPainting) return;
    if (keyframes.length < 2) {
      toast(
        "info",
        keyframes.length === 0
          ? "Capture two keyframes to play a time-lapse."
          : "Move the fronts and capture a second keyframe to play.",
      );
      return;
    }
    protectEdits();
    if (selection) select(null);
    // Edits made meanwhile, or a move along the timeline: there is nothing left to go on with.
    if (isAside && scene !== shown) endInterlude();
    halt();

    const fromEnd = playback.position >= keyframes.length - 1;
    const position = fromEnd ? 0 : Math.max(0, playback.position);
    const map = deps.getMap();
    const target = poseAt(position);
    shownPose = null;
    // Replaying from the end cuts to the opening shot; anything else glides there.
    if (map && target && !fromEnd && !isAside) {
      const from = readPose(map);
      if (!isSamePose(from, target)) leadIn = { from, elapsedMs: 0 };
    }
    morphs.forgetFailures();
    render(position, "playing");
    prepareFronts();
    moveCamera(position);
    unsubscribePainting = store.subscribe(
      (s) => s.isPainting,
      (painting) => {
        if (painting) pause();
      },
    );
    schedule();
  }

  function pause(): void {
    const { playback, setPlayback } = store.getState();
    halt();
    if (isAside) programme?.interludes.hold();
    if (playback.status !== "playing") return;
    setPlayback({ status: Number.isInteger(playback.position) ? "stopped" : "paused" });
  }

  function toggle(): void {
    if (store.getState().playback.status === "playing") pause();
    else play();
  }

  function stop(): void {
    if (store.getState().playback.status === "stopped") return;
    pause();
    if (goTo(0) !== null) easeCamera(0);
  }

  function seek(position: number): void {
    const target = goTo(position);
    if (target !== null) moveCamera(target);
  }

  function showFrame(position: number): void {
    halt();
    endInterlude();
    render(position, "playing");
    moveCamera(position);
  }

  function step(target: number): void {
    const wasPlaying = store.getState().playback.status === "playing";
    const reached = goTo(target);
    if (reached === null) return;
    if (wasPlaying) moveCamera(reached);
    else easeCamera(reached);
  }

  function next(): void {
    step(Math.floor(store.getState().playback.position) + 1);
  }

  function previous(): void {
    const { playback, keyframes } = store.getState();
    const { position, status } = playback;
    const start = Math.floor(position);
    const sinceStart = positionToTime(keyframes, position) - positionToTime(keyframes, start);
    // As on any player: a second press just after a restart goes back one further.
    const isRepeat = status === "playing" && sinceStart < PREVIOUS_GRACE_MS;
    step(isRepeat ? start - 1 : Math.ceil(position) - 1);
  }

  function open(keyframeId: string): void {
    const { keyframes, playback } = store.getState();
    const index = keyframes.findIndex((keyframe) => keyframe.id === keyframeId);
    if (index === -1) return;
    if (playback.status === "playing") pause();
    if (goTo(index) !== null) easeCamera(index);
  }

  /* -------------------------- lifecycle -------------------------- */

  /** Reordering, deleting and duplicating move the open keyframe under the playhead. */
  function followActiveKeyframe(): void {
    const { keyframes, activeKeyframeId, playback, setPlayback } = store.getState();
    if (playback.status === "playing") return;
    const last = Math.max(0, keyframes.length - 1);
    const index = keyframes.findIndex((keyframe) => keyframe.id === activeKeyframeId);
    const resting = Number.isInteger(playback.position) && index !== -1;
    const position = resting ? index : Math.min(playback.position, last);
    if (position !== playback.position) setPlayback({ position });
  }

  function watch(): () => void {
    const unsubscribers = [
      store.subscribe(
        (s) => s.keyframes,
        () => {
          followActiveKeyframe();
          publishMorphStatus();
          schedulePrepare();
        },
      ),
      store.subscribe(
        (s) => s.settings.morphFronts,
        () => {
          refresh();
          schedulePrepare();
        },
      ),
      store.subscribe(
        (s) => s.isPainting,
        (painting) => {
          if (!painting) schedulePrepare();
        },
      ),
    ];
    schedulePrepare();
    return () => {
      for (const unsubscribe of unsubscribers) unsubscribe();
      if (prepareTimer !== null) clearTimeout(prepareTimer);
      prepareTimer = null;
    };
  }

  function dispose(): void {
    pause();
    setInterludes(null);
    if (prepareTimer !== null) clearTimeout(prepareTimer);
    prepareTimer = null;
    morphs.clear();
    screening = null;
    shown = null;
    shownPose = null;
  }

  return {
    play,
    pause,
    toggle,
    stop,
    seek,
    showFrame,
    next,
    previous,
    open,
    setFilm,
    setInterludes,
    skipInterlude,
    watch,
    dispose,
  };
}

/** The app's one transport. */
export const playback: PlaybackController = createPlaybackEngine();
