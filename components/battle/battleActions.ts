import { framedArea, REFERENCE_STAGE } from "@/components/map/tools/stageFraming";
import { homeOf, canFight, type CountryStats, troopsOf, withParts } from "@/lib/battle/roster";
import { closeBattleWorker, requestBattle } from "@/lib/battle/client";
import type { BattleOrder } from "@/lib/battle/fight";
import type { BattleLength, BattleMode, BattleResult } from "@/lib/battle/types";
import { holdAutosave, releaseAutosave } from "@/lib/autosave";
import { COUNTRY_STATS_URL, EMPTY_SCENE, countryFlag } from "@/lib/constants";
import { conquestStage } from "@/lib/conquest/stage";
import { FightShow } from "@/lib/fights/show";
import { closeSound, wakeSound } from "@/lib/fights/sound";
import { getGeoClient } from "@/lib/geoClient";
import { formatSceneDate } from "@/lib/interpolate";
import { morphStatus, playback } from "@/lib/playbackEngine";
import { downloadProject } from "@/lib/projectIO";
import { canMakeVideos, FILM_STAGE, VideoError, videoFileName } from "@/lib/video/format";
import { hasUnsavedWork } from "@/components/editor/projectActions";
import {
  type BattleSideSetup,
  MAX_SIDES,
  SIDE_COLORS,
  newSide,
  useBattleStore,
} from "@/store/battleStore";
import { useMapStore } from "@/store/mapStore";
import { useWarStore, type WarStore } from "@/store/warStore";
import type { CountryFeature, Faction, Flag, ProjectFile, TerritoryMap } from "@/types/war";

export const BATTLE_SECONDS: Record<BattleLength, number> = { short: 24, medium: 45, long: 80 };

/** How many fronts must be ready before the first shot, and how long to wait for them. */
const FRONTS_AHEAD = 3;
const PREPARE_LIMIT_MS = 9000;
/** How long to wait for the first fight to load. The war does without it after that. */
const FIGHT_LIMIT_MS = 7000;
/** Time to take in who is fighting whom. */
const OPENING_HOLD_MS = 1100;

/* ------------------------------------------------------------------ */
/* The project that waits backstage                                    */
/* ------------------------------------------------------------------ */

type Backstage = Pick<
  WarStore,
  | "projectName"
  | "factions"
  | "scene"
  | "camera"
  | "keyframes"
  | "activeKeyframeId"
  | "settings"
  | "tool"
  | "activeFactionId"
  | "playback"
  | "past"
  | "future"
>;

let backstage: { project: Backstage; file: ProjectFile; isUnsaved: boolean } | null = null;
/** Bumped whenever a battle is started, stopped or left, so that late answers are ignored. */
let session = 0;
let stopWatching: (() => void) | null = null;
/** Ends the video that is being made and gives the map back, all at once. */
let stopFilming: (() => void) | null = null;
/** The fights of the battle on show, with their videos loaded. */
let fights: { show: FightShow; result: BattleResult } | null = null;

export function enterBattle(): void {
  if (backstage) return;
  playback.pause();
  const state = useWarStore.getState();
  const isUnsaved = hasUnsavedWork();
  holdAutosave();
  const { projectName, factions, scene, camera, keyframes, activeKeyframeId } = state;
  const { settings, tool, activeFactionId, playback: position, past, future } = state;
  backstage = {
    project: {
      projectName,
      factions,
      scene,
      camera,
      keyframes,
      activeKeyframeId,
      settings,
      tool,
      activeFactionId,
      playback: { ...position, status: "stopped" },
      past,
      future,
    },
    file: state.exportProject(),
    isUnsaved,
  };
  useWarStore.setState({ tool: "pan" });
  const { result } = useBattleStore.getState();
  if (result) {
    // The last battle is still here: switching to the editor and back must not lose it.
    useBattleStore.setState({ phase: "result", error: null });
    stageBattle(result, result.keyframes.length - 1);
  } else {
    useBattleStore.setState({ phase: "setup", error: null });
    showLineup();
  }
  void loadStats();
}

/** Back to the editor, exactly as it was. */
export function leaveBattle(): void {
  if (!backstage) return;
  endSession();
  stageFights(null);
  const { project } = backstage;
  backstage = null;
  putOnStage(project);
  releaseAutosave();
  // A battle that was cut short is gone; a finished one waits for the next visit.
  const { phase } = useBattleStore.getState();
  const isFinished = phase === "result" || phase === "filming";
  useBattleStore.setState((s) => ({
    phase: "off",
    result: isFinished ? s.result : null,
    error: null,
  }));
  if (!isFinished) dropVideo();
}

export function isProjectAtRisk(): boolean {
  return backstage?.isUnsaved ?? false;
}

export function backstageName(): string {
  return backstage?.project.projectName ?? "";
}

export function saveBackstage(): void {
  if (!backstage) return;
  downloadProject(backstage.file);
  backstage.isUnsaved = false;
}

/** Turns the battle that was just fought into the open project. */
export function keepBattle(): void {
  if (!backstage) return;
  playback.pause();
  endSession();
  stageFights(null);
  const { sides } = useBattleStore.getState();
  const { tool } = backstage.project;
  backstage = null;
  const { keyframes, factions, scene, activeKeyframeId } = useWarStore.getState();
  const open = keyframes.find((keyframe) => keyframe.id === activeKeyframeId);
  useBattleStore.setState({ phase: "off", result: null, error: null });
  dropVideo();
  releaseAutosave();
  useWarStore.setState({
    projectName: sides.map(nameOf).join(" vs "),
    // A fresh array, so that autosave sees a change now that it is listening again.
    keyframes: [...keyframes],
    // The film had its own idea of where the markers stand. The keyframe is what gets edited.
    scene: open?.scene ?? scene,
    factions: [...factions],
    tool,
    past: [],
    future: [],
  });
}

/** Keeps what is loaded when the same battle is shown again. */
function stageFights(result: BattleResult | null): void {
  const wanted = useBattleStore.getState().showFights ? result : null;
  if (fights && fights.result !== wanted) {
    playback.setInterludes(null);
    fights.show.dispose();
    fights = null;
  }
  if (!wanted || wanted.fights.length === 0) {
    closeSound();
    return;
  }
  fights ??= { result: wanted, show: new FightShow(wanted.fights, wanted.factions) };
  playback.setInterludes(fights.show);
}

function endSession(): void {
  session += 1;
  stopWatching?.();
  stopWatching = null;
  stopFilming?.();
  playback.pause();
  closeBattleWorker();
}

/** Swaps what the map and the HUD show. The epoch keeps unfinished edits out of it. */
function putOnStage(patch: Partial<WarStore>): void {
  useWarStore.setState((s) => ({
    ...patch,
    selection: null,
    isPainting: false,
    projectEpoch: s.projectEpoch + 1,
  }));
}

/* ------------------------------------------------------------------ */
/* Line-up                                                             */
/* ------------------------------------------------------------------ */

async function loadStats(): Promise<void> {
  if (useBattleStore.getState().stats) return;
  try {
    const response = await fetch(COUNTRY_STATS_URL);
    if (!response.ok) throw new Error();
    useBattleStore.setState({ stats: (await response.json()) as CountryStats });
    showLineup();
  } catch {
    useBattleStore.setState({
      error: "The country figures did not load. Check your connection and open Battle again.",
    });
  }
}

export function findCountry(id: string): CountryFeature | undefined {
  return useMapStore.getState().countries?.features.find((c) => c.properties.id === id);
}

export function countryName(id: string): string {
  return findCountry(id)?.properties.name ?? id;
}

export function flagFor(id: string): Flag {
  const country = findCountry(id)?.properties;
  return country?.iso2
    ? countryFlag(country.iso2, country.name)
    : { id: `flag-${id}`, label: country?.name ?? id, code: null, src: null };
}

export function troopsFor(id: string): number {
  const { stats } = useBattleStore.getState();
  if (!stats) return 0;
  return withParts(id).reduce((sum, part) => sum + troopsOf(stats[part]), 0);
}

/** One country goes by its own name; several are an alliance. */
export function nameOf(side: BattleSideSetup): string {
  const [only] = side.countryIds;
  if (side.isDefaultName && side.countryIds.length === 1 && only) return countryName(only);
  return side.name;
}

function strongestFirst(ids: readonly string[]): string[] {
  return [...ids].sort((a, b) => troopsFor(b) - troopsFor(a));
}

function lineupFactions(sides: readonly BattleSideSetup[]): Faction[] {
  return sides.map((side): Faction => {
    const [leader] = strongestFirst(side.countryIds);
    return {
      id: side.id,
      name: nameOf(side),
      fill: side.fill,
      border: side.border,
      flag: leader
        ? flagFor(leader)
        : { id: `flag-${side.id}`, label: side.name, code: null, src: null },
      overlordId: null,
      hudVisible: side.countryIds.length > 0,
    };
  });
}

function today(): number {
  const now = new Date();
  return Math.floor(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 86_400_000);
}

type Extent = [west: number, south: number, east: number, north: number];

/** Islands smaller than this share of the largest part do not decide where to look. */
const MINOR_PART = 0.12;

/** Where the sizeable parts of a country are: both halves of Malaysia, but not the Azores. */
function extentsOf(id: string): Extent[] {
  const geometry = findCountry(id)?.geometry;
  if (!geometry) return [];
  const parts = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
  const extents = parts.flatMap(([ring]): Extent[] => {
    if (!ring?.length) return [];
    const extent: Extent = [180, 90, -180, -90];
    for (const [lng = 0, lat = 0] of ring) {
      extent[0] = Math.min(extent[0], lng);
      extent[1] = Math.min(extent[1], lat);
      extent[2] = Math.max(extent[2], lng);
      extent[3] = Math.max(extent[3], lat);
    }
    return [extent];
  });
  const sizeOf = ([w, s, e, n]: Extent) => (e - w) * (n - s);
  const largest = Math.max(...extents.map(sizeOf));
  return extents
    .filter((extent) => sizeOf(extent) >= largest * MINOR_PART)
    .sort((a, b) => sizeOf(b) - sizeOf(a));
}

/** Moves the map to the countries picked so far, for picks that were not made on it. */
export function showSidesOnMap(): void {
  const { map } = useMapStore.getState();
  const ids = useBattleStore.getState().sides.flatMap((side) => side.countryIds);
  const extents = ids.flatMap(extentsOf);
  const [first] = extents;
  if (!map || !first) return;
  const middle = (first[0] + first[2]) / 2;
  let [west, south, east, north]: Extent = [middle + 180, 90, middle - 180, -90];
  for (const [w, s, e, n] of extents) {
    // The short way round: Russia and Alaska are neighbours.
    const turn = Math.round((middle - (w + e) / 2) / 360) * 360;
    west = Math.min(west, w + turn);
    east = Math.max(east, e + turn);
    south = Math.min(south, s);
    north = Math.max(north, n);
  }
  const { clientWidth, clientHeight } = map.getContainer();
  const camera = map.cameraForBounds(
    [
      [west, Math.max(south, -72)],
      [east, Math.min(north, 80)],
    ],
    {
      // The casualties and the date lie over the top of the map.
      padding: {
        top: clientHeight * 0.2,
        bottom: clientHeight * 0.08,
        left: clientWidth * 0.08,
        right: clientWidth * 0.08,
      },
      maxZoom: map.getMinZoom() + 5.5,
      bearing: 0,
    },
  );
  if (camera) map.easeTo({ ...camera, pitch: 0, duration: 900 });
}

let drawing = 0;

/** Shows the sides on the map as they are being put together. */
function showLineup(): void {
  const { sides, phase } = useBattleStore.getState();
  if (phase !== "setup") return;
  drawing += 1;
  const drawn = drawing;
  const factions = lineupFactions(sides);
  const allies = Object.fromEntries(
    sides.map((side) => [side.id, strongestFirst(side.countryIds).slice(1).map(flagFor)]),
  );
  putOnStage({
    factions,
    activeFactionId: factions[useBattleStore.getState().activeSide]?.id ?? factions[0]?.id ?? "",
    keyframes: [],
    activeKeyframeId: null,
    past: [],
    future: [],
    playback: { ...useWarStore.getState().playback, status: "stopped", position: 0 },
    scene: {
      ...EMPTY_SCENE,
      date: formatSceneDate(today(), "Nov 18, 1939"),
      casualties: Object.fromEntries(sides.map((side) => [side.id, 0])),
      allies,
      territories: useWarStore.getState().scene.territories,
    },
  });

  void (async () => {
    let territories: TerritoryMap = {};
    for (const side of sides) {
      for (const id of side.countryIds.flatMap(withParts)) {
        const country = findCountry(id);
        if (!country) continue;
        const update = await getGeoClient().assignArea(territories, side.id, country.geometry);
        if (drawn !== drawing) return;
        territories = { ...territories, ...update.changed };
      }
    }
    if (useBattleStore.getState().phase !== "setup") return;
    useWarStore.setState((s) => ({ scene: { ...s.scene, territories } }));
  })().catch(() => undefined);
}

function editSides(change: (sides: BattleSideSetup[]) => BattleSideSetup[]): void {
  useBattleStore.setState((s) => ({ sides: change(s.sides), error: null }));
  showLineup();
}

export function setBattleMode(mode: BattleMode): void {
  const { sides } = useBattleStore.getState();
  // A duel keeps the leader of each of the first two sides.
  const next =
    mode === "duel"
      ? [0, 1].map((i) => {
          const side = sides[i] ?? newSide(i);
          return { ...side, countryIds: strongestFirst(side.countryIds).slice(0, 1) };
        })
      : sides;
  useBattleStore.setState((s) => ({ mode, activeSide: Math.min(s.activeSide, next.length - 1) }));
  editSides(() => next);
}

export function setActiveSide(index: number): void {
  useBattleStore.setState({ activeSide: index });
  const id = useBattleStore.getState().sides[index]?.id;
  // The active faction colours the hover highlight and the accent.
  if (id) useWarStore.setState({ activeFactionId: id });
}

/** Puts a country on a side, taking it from any other. */
export function addCountry(rawId: string, index = useBattleStore.getState().activeSide): boolean {
  const id = homeOf(rawId);
  const { mode, stats, sides } = useBattleStore.getState();
  if (stats && !canFight(stats[id])) {
    useWarStore.getState().toast("info", `Nobody lives in ${countryName(id)}, so it cannot fight.`);
    return false;
  }
  const next = sides.map((side, i) => {
    const others = side.countryIds.filter((other) => other !== id);
    if (i !== index) return { ...side, countryIds: others };
    return { ...side, countryIds: mode === "duel" ? [id] : [...others, id] };
  });
  // In a duel the next tap is for the opponent.
  if (mode === "duel") {
    const open = next.findIndex((side) => side.countryIds.length === 0);
    setActiveSide(open === -1 ? 1 - index : open);
  }
  editSides(() => next);
  return true;
}

export function removeCountry(id: string): void {
  editSides((sides) =>
    sides.map((side) => ({ ...side, countryIds: side.countryIds.filter((other) => other !== id) })),
  );
}

/** A tap on the map: on or off the active side. */
export function toggleCountry(rawId: string): void {
  const id = homeOf(rawId);
  const { sides, activeSide, mode } = useBattleStore.getState();
  const holder = sides.findIndex((side) => side.countryIds.includes(id));
  if (holder !== -1 && (holder === activeSide || mode === "duel")) {
    removeCountry(id);
    if (mode === "duel") setActiveSide(holder);
  } else {
    addCountry(id);
  }
}

export function addSide(): void {
  const { sides } = useBattleStore.getState();
  if (sides.length >= MAX_SIDES) return;
  const taken = new Set(sides.map((side) => side.id));
  const index = SIDE_COLORS.findIndex((_, i) => !taken.has(`side-${i}`));
  editSides((current) => [...current, newSide(index)]);
  setActiveSide(sides.length);
}

export function removeSide(index: number): void {
  const { sides, activeSide } = useBattleStore.getState();
  if (sides.length <= 2) return;
  editSides((current) => current.filter((_, i) => i !== index));
  setActiveSide(Math.min(activeSide > index ? activeSide - 1 : activeSide, sides.length - 2));
}

export function renameSide(index: number, text: string): void {
  const name = text.trim().replace(/\s+/g, " ").slice(0, 40);
  editSides((sides) =>
    sides.map((side, i) =>
      i !== index
        ? side
        : name
          ? { ...side, name, isDefaultName: false }
          : { ...side, name: newSide(Number(side.id.slice(5))).name, isDefaultName: true },
    ),
  );
}

export function clearSides(): void {
  editSides((sides) => sides.map((side) => ({ ...side, countryIds: [] })));
  setActiveSide(0);
}

function pick<T>(items: readonly T[]): T | undefined {
  return items[Math.floor(Math.random() * items.length)];
}

/** Draws neighbours of roughly matching strength: the fights worth watching. */
export function drawLots(): void {
  const { stats, mode, sides } = useBattleStore.getState();
  if (!stats) return;
  const candidates = Object.entries(stats)
    .filter(([id, figures]) => homeOf(id) === id && canFight(figures) && findCountry(id))
    .map(([id, [, , , lng, lat]]) => ({ id, lng, lat, troops: troopsFor(id) }))
    .filter(({ troops }) => troops > (mode === "duel" ? 30_000 : 9_000));
  const first = pick(candidates);
  if (!first) return;
  const distance = (c: { lng: number; lat: number }) => {
    const turn = Math.abs(c.lng - first.lng);
    const across = Math.min(turn, 360 - turn) * Math.cos((first.lat * Math.PI) / 180);
    return Math.hypot(across, c.lat - first.lat);
  };
  const near = candidates.filter((c) => c !== first).sort((a, b) => distance(a) - distance(b));

  if (mode === "duel") {
    const isMatch = (c: { troops: number }) =>
      Math.abs(Math.log(c.troops / first.troops)) < Math.log(3.2);
    const second = pick(near.filter(isMatch).slice(0, 3)) ?? near[0];
    if (!second) return;
    editSides((current) =>
      current.map((side, i) => ({ ...side, countryIds: [(i === 0 ? first : second).id] })),
    );
    setActiveSide(0);
    showSidesOnMap();
    return;
  }
  const size = sides.length * (3 + Math.floor(Math.random() * 2));
  const drawn = [first, ...near.slice(0, size - 1)].sort((a, b) => b.troops - a.troops);
  const teams = sides.map(() => ({ ids: [] as string[], troops: 0 }));
  for (const country of drawn) {
    // Always to the weakest side so far, which keeps it open to the end.
    const weakest = teams.reduce((a, b) => (b.troops < a.troops ? b : a));
    weakest.ids.push(country.id);
    weakest.troops += country.troops;
  }
  editSides((current) => current.map((side, i) => ({ ...side, countryIds: teams[i]?.ids ?? [] })));
  setActiveSide(0);
  showSidesOnMap();
}

/* ------------------------------------------------------------------ */
/* Battle                                                              */
/* ------------------------------------------------------------------ */

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** What the stage shows of a composed shot, in pixels of the reference stage. */
function measureFrame(): { width: number; height: number } {
  const container = useMapStore.getState().map?.getContainer();
  return framedArea(
    container?.clientWidth || REFERENCE_STAGE.width,
    container?.clientHeight || REFERENCE_STAGE.height,
  );
}

async function frontsReady(isCurrent: () => boolean): Promise<void> {
  // The film is ready as it is. Only without a layer to draw it are shapes worked out.
  if (conquestStage.getState().isReady) return;
  const until = performance.now() + PREPARE_LIMIT_MS;
  while (isCurrent() && performance.now() < until) {
    const { ready, total } = morphStatus.getState();
    if (total > 0 && ready >= Math.min(FRONTS_AHEAD, total)) return;
    await sleep(80);
  }
}

export async function startBattle(): Promise<void> {
  const battle = useBattleStore.getState();
  const sides = battle.sides.filter((side) => side.countryIds.length > 0);
  if (sides.length < 2) return;
  endSession();
  // Now, in the click: by the time the first fight is on it would be too late to ask.
  if (battle.showFights && !(battle.autoVideo && canMakeVideos())) wakeSound();
  const mine = session;
  const isCurrent = () => mine === session;
  dropVideo();
  useBattleStore.setState({ phase: "fighting", result: null, error: null });
  // The panel shrinks for the show; shots are composed for the stage that leaves.
  await nextFrame();
  await nextFrame();
  try {
    const order: BattleOrder = {
      sides: sides.map((side) => ({
        id: side.id,
        name: nameOf(side),
        fill: side.fill,
        border: side.border,
        countryIds: side.countryIds,
      })),
      balance: battle.balance,
      seconds: BATTLE_SECONDS[battle.length],
      seed: Math.floor(Math.random() * 0x7fffffff) + 1,
      startDay: today(),
      frame: measureFrame(),
    };
    const result = await requestBattle(order);
    if (!isCurrent()) return;
    if (result.keyframes.length === 0) {
      throw new Error("The battle came out empty. Try other countries.");
    }
    useBattleStore.setState({ result, order });
    if (battle.autoVideo && canMakeVideos()) {
      await createVideo();
      return;
    }
    stageBattle(result, 0);
    stageFights(result);
    await Promise.all([
      frontsReady(isCurrent),
      Promise.race([fights?.show.ready, sleep(FIGHT_LIMIT_MS)]),
      sleep(OPENING_HOLD_MS),
    ]);
    if (!isCurrent()) return;
    watchBattle();
  } catch (error) {
    if (!isCurrent()) return;
    useBattleStore.setState({
      phase: "setup",
      error: error instanceof Error ? error.message : "The battle could not be worked out.",
    });
    showLineup();
  }
}

/** Puts a battle in the store like any other project, open at one of its keyframes. */
function stageBattle({ factions, keyframes, film }: BattleResult, index: number): void {
  const keyframe = keyframes[index];
  if (!keyframe) return;
  const { settings, playback: transport } = useWarStore.getState();
  putOnStage({
    factions,
    activeFactionId: factions[0]?.id ?? "",
    scene: keyframe.scene,
    keyframes,
    activeKeyframeId: keyframe.id,
    settings: { ...settings, followCamera: true, morphFronts: true },
    playback: { ...transport, status: "stopped", position: index, loop: false },
    past: [],
    future: [],
  });
  playback.setFilm(film);
  playback.open(keyframe.id);
}

/** Plays the battle from the beginning and reveals the result at the end. */
export function watchBattle(): void {
  const { result } = useBattleStore.getState();
  if (!result) return;
  stopWatching?.();
  playback.pause();
  stageFights(result);
  playback.seek(0);
  useBattleStore.setState({ phase: "watching" });
  playback.play();
  stopWatching = useWarStore.subscribe(
    (s) => s.playback.status === "stopped" && s.playback.position >= s.keyframes.length - 1,
    (isOver) => {
      if (isOver) useBattleStore.setState({ phase: "result" });
    },
  );
}

export function changeCountries(): void {
  endSession();
  stageFights(null);
  dropVideo();
  useBattleStore.setState({ phase: "setup", result: null, error: null });
  showLineup();
}

/* ------------------------------------------------------------------ */
/* Video                                                               */
/* ------------------------------------------------------------------ */

function dropVideo(): void {
  const { video } = useBattleStore.getState();
  if (video) URL.revokeObjectURL(video.url);
  useBattleStore.setState({ video: null, videoError: null });
}

/** The same war with its shots composed for a wide picture, whatever this screen is like. */
async function widescreen(result: BattleResult, order: BattleOrder): Promise<BattleResult> {
  const frame = framedArea(FILM_STAGE.width, FILM_STAGE.height);
  const isWide = Math.abs(order.frame.width / order.frame.height / (16 / 9) - 1) < 0.01;
  return isWide ? result : requestBattle({ ...order, frame });
}

/** Makes a 16:9 video of the battle that was just fought. The page shows it as it grows. */
export async function createVideo(): Promise<void> {
  const { result, order, sides, videoOptions } = useBattleStore.getState();
  const { map } = useMapStore.getState();
  if (!result || !order || !map) return;
  endSession();
  // They would take memory that the video needs. Watching again brings them back.
  stageFights(null);
  dropVideo();
  const control = new AbortController();
  const { signal } = control;
  let returnStage: (() => void) | null = null;
  const stop = () => {
    stopFilming = null;
    control.abort();
    returnStage?.();
  };
  stopFilming = stop;
  useBattleStore.setState({
    phase: "filming",
    progress: { share: 0, secondsLeft: null },
  });

  let videoError: string | null = null;
  try {
    const [{ choosePlan }, { recordWar }, { borrowStage }] = await Promise.all([
      import("@/lib/video/encoder"),
      import("@/lib/video/record"),
      import("@/lib/video/stage"),
    ]);
    const [plan, war] = await Promise.all([choosePlan(videoOptions), widescreen(result, order)]);
    signal.throwIfAborted();
    returnStage = borrowStage(map, plan.width);
    stageBattle(war, 0);
    const { showFights, fightSound } = useBattleStore.getState();
    const cues = showFights ? war.fights : [];
    const { blob, poster, seconds } = await recordWar(
      map,
      plan,
      { cues, hasSound: fightSound },
      signal,
      (progress) => useBattleStore.setState({ progress }),
    );
    const title = sides
      .filter((side) => side.countryIds.length > 0)
      .map(nameOf)
      .join(" vs ");
    useBattleStore.setState({
      video: {
        url: URL.createObjectURL(blob),
        poster,
        fileName: videoFileName(title),
        bytes: blob.size,
        seconds,
        width: plan.width,
        height: plan.height,
        options: videoOptions,
      },
    });
  } catch (error) {
    // Called off: whoever did so has taken over from here.
    if (signal.aborted) return;
    videoError =
      error instanceof VideoError
        ? error.message
        : "This device stopped writing the video. Try 720p, or close other tabs and apps.";
  }
  stop();
  playback.pause();
  useBattleStore.setState({ phase: "result", progress: null, videoError });
  stageBattle(result, result.keyframes.length - 1);
}

/** Back to the result, without a video. */
export function cancelVideo(): void {
  const { result } = useBattleStore.getState();
  if (!result) return;
  endSession();
  useBattleStore.setState({ phase: "result", progress: null });
  stageBattle(result, result.keyframes.length - 1);
}
