import { create } from "zustand";
import { subscribeWithSelector } from "zustand/middleware";
import {
  BRUSH_MAX_KM,
  BRUSH_MIN_KM,
  DEFAULT_BRUSH,
  DEFAULT_CAMERA,
  DEFAULT_FACTIONS,
  DEFAULT_SETTINGS,
  DEFAULT_TRANSITION_MS,
  DEFAULT_TROOP_TOOL,
  EMPTY_SCENE,
  FACTION_PALETTE,
  HISTORY_LIMIT,
  MARKER_ROTATION_LIMIT,
  MARKER_SCALE_MAX,
  MARKER_SCALE_MIN,
} from "@/lib/constants";
import { clamp, createId } from "@/lib/utils";
import type {
  BattleStamp,
  BrushSettings,
  CameraPose,
  Faction,
  FactionId,
  Flag,
  Headline,
  Keyframe,
  PipMedia,
  PlaybackState,
  ProjectFile,
  ProjectSettings,
  Scene,
  Selection,
  StampKind,
  TerritoryUpdate,
  Toast,
  ToolId,
  TroopMarker,
  TroopToolSettings,
} from "@/types/war";
import { PROJECT_FORMAT, PROJECT_VERSION } from "@/types/war";

/** What Undo/Redo restores. Snapshots share structure, so they are cheap. */
interface HistoryEntry {
  scene: Scene;
  factions: Faction[];
  /** Which keyframe the scene belonged to, so stepping back also steps the timeline. */
  activeKeyframeId: string | null;
}

export interface WarState {
  projectName: string;
  factions: Faction[];
  /** The live scene: what the map and HUD show, in editing and in playback. */
  scene: Scene;
  camera: CameraPose;
  keyframes: Keyframe[];
  activeKeyframeId: string | null;
  settings: ProjectSettings;

  tool: ToolId;
  activeFactionId: FactionId;
  brush: BrushSettings;
  troopTool: TroopToolSettings;
  stampKind: StampKind;
  selection: Selection;
  cinema: boolean;
  isPainting: boolean;
  playback: PlaybackState;
  toasts: Toast[];

  past: HistoryEntry[];
  future: HistoryEntry[];
  /** Undo was pressed before the engine had finished the stroke. */
  undoWaiting: boolean;
  /**
   * Goes up whenever another project takes over. Async work compares it before writing:
   * a result that was asked for under an older number belongs to a project that is gone.
   */
  projectEpoch: number;
}

export interface WarActions {
  /* history */
  /** Push the current state onto the undo stack. Call BEFORE a mutation. */
  checkpoint(): void;
  /** During a stroke this waits for its end, then takes the whole stroke back. */
  undo(): void;
  redo(): void;

  /* tools */
  setTool(tool: ToolId): void;
  setActiveFaction(id: FactionId): void;
  setBrush(patch: Partial<BrushSettings>): void;
  setTroopTool(patch: Partial<TroopToolSettings>): void;
  setStampKind(kind: StampKind): void;
  select(selection: Selection): void;
  setCinema(on: boolean): void;
  setSettings(patch: Partial<ProjectSettings>): void;
  setProjectName(name: string): void;

  /* territory */
  beginStroke(): void;
  /** A stroke that changed nothing leaves no undo step behind. */
  endStroke(): void;
  /**
   * Merge an engine result into the scene and add casualties when enabled.
   * Does NOT checkpoint: `beginStroke` or the caller has already done so.
   * Ignored when the receiving faction no longer exists.
   */
  applyTerritoryUpdate(update: TerritoryUpdate, factionId: FactionId | null): void;
  clearTerritory(factionId: FactionId): void;

  /* factions */
  addFaction(partial?: Partial<Omit<Faction, "id">>): FactionId;
  updateFaction(id: FactionId, patch: Partial<Omit<Faction, "id">>): void;
  removeFaction(id: FactionId): void;
  moveFaction(id: FactionId, direction: -1 | 1): void;
  addAlly(factionId: FactionId, flag: Flag): void;
  removeAlly(factionId: FactionId, flagId: string): void;

  /* HUD */
  setCasualties(factionId: FactionId, value: number): void;
  setDate(date: string): void;
  setPip(pip: PipMedia | null): void;
  setHeadline(headline: Headline | null): void;

  /* markers. `live` skips the undo checkpoint, for drags and slider moves. */
  addTroops(markers: Omit<TroopMarker, "id">[]): string[];
  updateTroop(id: string, patch: Partial<Omit<TroopMarker, "id">>, live?: boolean): void;
  addStamp(stamp: Omit<BattleStamp, "id">): string;
  updateStamp(id: string, patch: Partial<Omit<BattleStamp, "id">>, live?: boolean): void;
  removeMarker(selection: NonNullable<Selection>): void;

  /* camera: written by the map when a move ends */
  setCamera(camera: CameraPose): void;

  /* keyframes */
  captureKeyframe(): string;
  /** Overwrite a keyframe with the live scene and camera. */
  updateKeyframe(id: string): void;
  setKeyframeTransition(id: string, transitionMs: number): void;
  duplicateKeyframe(id: string): void;
  removeKeyframe(id: string): void;
  moveKeyframe(id: string, toIndex: number): void;

  /* playback: driven by lib/playbackEngine.ts */
  setPlayback(patch: Partial<PlaybackState>): void;
  /** Replace the live scene without touching history. Playback only. */
  showScene(scene: Scene): void;

  /* project */
  exportProject(): ProjectFile;
  loadProject(project: ProjectFile): void;
  newProject(): void;

  /* toasts */
  toast(tone: Toast["tone"], message: string): void;
  dismissToast(id: string): void;
}

export type WarStore = WarState & WarActions;

function snapshot(state: WarState): HistoryEntry {
  return {
    scene: state.scene,
    factions: state.factions,
    activeKeyframeId: state.activeKeyframeId,
  };
}

/** The state after stepping to a history entry, shared by undo and redo. */
function restore(state: WarState, entry: HistoryEntry): Partial<WarState> {
  const patch: Partial<WarState> = {
    scene: entry.scene,
    factions: entry.factions,
    activeFactionId: entry.factions.some((f) => f.id === state.activeFactionId)
      ? state.activeFactionId
      : (entry.factions[0]?.id ?? state.activeFactionId),
    selection: null,
  };
  if (entry.activeKeyframeId === state.activeKeyframeId) return patch;
  // The keyframe may have been deleted since; then the timeline stays where it is.
  const index = state.keyframes.findIndex((k) => k.id === entry.activeKeyframeId);
  if (index === -1) return patch;
  return {
    ...patch,
    activeKeyframeId: entry.activeKeyframeId,
    playback: { ...state.playback, status: "stopped", position: index },
  };
}

function pushHistory(state: WarState): Pick<WarState, "past" | "future"> {
  return { past: [...state.past.slice(-(HISTORY_LIMIT - 1)), snapshot(state)], future: [] };
}

/** Walks overlords to the lead faction; guards against accidental cycles. */
export function leadFactionId(factions: readonly Faction[], id: FactionId): FactionId {
  const seen = new Set<FactionId>();
  let current = id;
  while (!seen.has(current)) {
    seen.add(current);
    const next = factions.find((f) => f.id === current)?.overlordId;
    if (!next || !factions.some((f) => f.id === next)) return current;
    current = next;
  }
  return id;
}

function normalizeRotation(value: number): number {
  return clamp(Math.round(value), -MARKER_ROTATION_LIMIT, MARKER_ROTATION_LIMIT);
}

function freshState(): WarState {
  return {
    projectName: "Untitled war",
    factions: DEFAULT_FACTIONS.map((f) => ({ ...f })),
    scene: EMPTY_SCENE,
    camera: DEFAULT_CAMERA,
    keyframes: [],
    activeKeyframeId: null,
    settings: DEFAULT_SETTINGS,
    tool: "brush",
    activeFactionId: DEFAULT_FACTIONS[0]?.id ?? "red",
    brush: DEFAULT_BRUSH,
    troopTool: DEFAULT_TROOP_TOOL,
    stampKind: "explosion",
    selection: null,
    cinema: false,
    isPainting: false,
    playback: { status: "stopped", position: 0, speed: 1, loop: false },
    toasts: [],
    past: [],
    future: [],
    undoWaiting: false,
    projectEpoch: 0,
  };
}

export const useWarStore = create<WarStore>()(
  subscribeWithSelector((set, get) => ({
    ...freshState(),

    checkpoint: () => set((s) => pushHistory(s)),

    undo: () =>
      set((s) => {
        if (s.isPainting) return { undoWaiting: true };
        const previous = s.past[s.past.length - 1];
        if (!previous || s.playback.status === "playing") return s;
        return {
          past: s.past.slice(0, -1),
          future: [snapshot(s), ...s.future],
          ...restore(s, previous),
        };
      }),

    redo: () =>
      set((s) => {
        if (s.isPainting) return { undoWaiting: false };
        const next = s.future[0];
        if (!next || s.playback.status === "playing") return s;
        return {
          past: [...s.past, snapshot(s)],
          future: s.future.slice(1),
          ...restore(s, next),
        };
      }),

    setTool: (tool) => set({ tool, selection: null }),
    setActiveFaction: (activeFactionId) => set({ activeFactionId }),
    setBrush: (patch) =>
      set((s) => {
        const brush = { ...s.brush, ...patch };
        return {
          brush: { ...brush, radiusKm: clamp(Math.round(brush.radiusKm), BRUSH_MIN_KM, BRUSH_MAX_KM) },
        };
      }),
    setTroopTool: (patch) => set((s) => ({ troopTool: { ...s.troopTool, ...patch } })),
    setStampKind: (stampKind) => set({ stampKind }),
    select: (selection) => set({ selection }),
    setCinema: (cinema) => set({ cinema, selection: null }),
    setSettings: (patch) => set((s) => ({ settings: { ...s.settings, ...patch } })),
    setProjectName: (projectName) => set({ projectName }),

    beginStroke: () =>
      set((s) => ({
        // Redo steps survive until the stroke actually changes something.
        past: pushHistory(s).past,
        isPainting: true,
        undoWaiting: false,
        selection: null,
      })),

    endStroke: () => {
      const { isPainting, past, scene, factions, undoWaiting, undo } = get();
      if (!isPainting) return;
      const start = past[past.length - 1];
      const changedNothing = start?.scene === scene && start.factions === factions;
      set({
        isPainting: false,
        undoWaiting: false,
        ...(changedNothing ? { past: past.slice(0, -1) } : {}),
      });
      if (undoWaiting && !changedNothing) undo();
    },

    applyTerritoryUpdate: (update, factionId) =>
      set((s) => {
        // Deleted while the engine was working: its land would exist without an owner.
        if (factionId !== null && !s.factions.some((f) => f.id === factionId)) return s;
        const territories = { ...s.scene.territories, ...update.changed };
        const future = s.future.length > 0 ? [] : s.future;
        if (!s.settings.autoCasualties) return { future, scene: { ...s.scene, territories } };

        const casualties = { ...s.scene.casualties };
        const add = (id: FactionId, amount: number) => {
          if (amount > 0) casualties[id] = (casualties[id] ?? 0) + amount;
        };
        const attacker = factionId === null ? null : leadFactionId(s.factions, factionId);
        let transferredKm2 = 0;
        for (const [id, km2] of Object.entries(update.lostKm2)) {
          const defender = leadFactionId(s.factions, id);
          // Land changing hands inside one coalition costs nobody anything.
          if (defender === attacker) transferredKm2 += km2;
          else if (attacker !== null) add(defender, km2 * s.settings.defenderLossPerKm2);
        }
        if (attacker !== null) {
          const conquered = Math.max(0, update.gainedKm2 - transferredKm2);
          add(attacker, conquered * s.settings.attackerLossPerKm2);
        }
        return { future, scene: { ...s.scene, territories, casualties } };
      }),

    clearTerritory: (factionId) =>
      set((s) => ({
        ...pushHistory(s),
        scene: { ...s.scene, territories: { ...s.scene.territories, [factionId]: null } },
      })),

    addFaction: (partial = {}) => {
      const id = createId("faction");
      set((s) => {
        const used = new Set(s.factions.map((f) => f.fill.toLowerCase()));
        const colour =
          FACTION_PALETTE.find((c) => !used.has(c.fill)) ??
          FACTION_PALETTE[s.factions.length % FACTION_PALETTE.length] ??
          { fill: "#475569", border: "#cbd5e1" };
        const faction: Faction = {
          name: partial.overlordId ? "New vassal" : "New faction",
          fill: colour.fill,
          border: colour.border,
          flag: { id: createId("flag"), label: "No flag", code: null, src: null },
          overlordId: null,
          hudVisible: !partial.overlordId,
          ...partial,
          id,
        };
        return {
          ...pushHistory(s),
          factions: [...s.factions, faction],
          activeFactionId: id,
          scene: { ...s.scene, casualties: { ...s.scene.casualties, [id]: 0 } },
        };
      });
      return id;
    },

    updateFaction: (id, patch) =>
      set((s) => {
        if (patch.overlordId) {
          // Refuse a loop: an overlord cannot become its own vassal's vassal.
          const trial = s.factions.map((f) => (f.id === id ? { ...f, overlordId: null } : f));
          if (leadFactionId(trial, patch.overlordId) === id) return s;
        }
        return {
          ...pushHistory(s),
          factions: s.factions.map((f) => (f.id === id ? { ...f, ...patch } : f)),
        };
      }),

    removeFaction: (id) =>
      set((s) => {
        if (s.factions.length <= 1) return s;
        const factions = s.factions
          .filter((f) => f.id !== id)
          .map((f) => (f.overlordId === id ? { ...f, overlordId: null, hudVisible: true } : f));
        const { [id]: _territory, ...territories } = s.scene.territories;
        const { [id]: _casualties, ...casualties } = s.scene.casualties;
        const { [id]: _allies, ...allies } = s.scene.allies;
        return {
          ...pushHistory(s),
          factions,
          activeFactionId: s.activeFactionId === id ? (factions[0]?.id ?? "") : s.activeFactionId,
          scene: {
            ...s.scene,
            territories,
            casualties,
            allies,
            troops: s.scene.troops.filter((t) => t.factionId !== id),
          },
        };
      }),

    moveFaction: (id, direction) =>
      set((s) => {
        const from = s.factions.findIndex((f) => f.id === id);
        const to = from + direction;
        const moving = s.factions[from];
        if (!moving || to < 0 || to >= s.factions.length) return s;
        const factions = s.factions.filter((f) => f.id !== id);
        factions.splice(to, 0, moving);
        return { ...pushHistory(s), factions };
      }),

    addAlly: (factionId, flag) =>
      set((s) => {
        const current = s.scene.allies[factionId] ?? [];
        if (current.some((f) => f.id === flag.id)) return s;
        return {
          ...pushHistory(s),
          scene: { ...s.scene, allies: { ...s.scene.allies, [factionId]: [...current, flag] } },
        };
      }),

    removeAlly: (factionId, flagId) =>
      set((s) => ({
        ...pushHistory(s),
        scene: {
          ...s.scene,
          allies: {
            ...s.scene.allies,
            [factionId]: (s.scene.allies[factionId] ?? []).filter((f) => f.id !== flagId),
          },
        },
      })),

    setCasualties: (factionId, value) =>
      set((s) => {
        // Painting adds fractions that no field shows, so leaving a field is not yet an edit.
        if (Math.round(s.scene.casualties[factionId] ?? 0) === Math.round(value)) return s;
        const casualties = { ...s.scene.casualties, [factionId]: Math.max(0, value) };
        return { ...pushHistory(s), scene: { ...s.scene, casualties } };
      }),

    setDate: (date) => set((s) => ({ ...pushHistory(s), scene: { ...s.scene, date } })),
    setPip: (pip) => set((s) => ({ ...pushHistory(s), scene: { ...s.scene, pip } })),
    setHeadline: (headline) =>
      set((s) => ({ ...pushHistory(s), scene: { ...s.scene, headline } })),

    addTroops: (markers) => {
      const created = markers.map((m) => ({
        ...m,
        id: createId("troop"),
        rotation: normalizeRotation(m.rotation),
      }));
      set((s) => ({
        ...pushHistory(s),
        scene: { ...s.scene, troops: [...s.scene.troops, ...created] },
      }));
      return created.map((m) => m.id);
    },

    updateTroop: (id, patch, live = false) =>
      set((s) => ({
        ...(live ? {} : pushHistory(s)),
        scene: {
          ...s.scene,
          troops: s.scene.troops.map((t) => {
            if (t.id !== id) return t;
            const next = { ...t, ...patch };
            return {
              ...next,
              rotation: normalizeRotation(next.rotation),
              scale: clamp(next.scale, MARKER_SCALE_MIN, MARKER_SCALE_MAX),
              value: Math.max(0, Math.round(next.value)),
            };
          }),
        },
      })),

    addStamp: (stamp) => {
      const id = createId("stamp");
      set((s) => ({
        ...pushHistory(s),
        scene: { ...s.scene, stamps: [...s.scene.stamps, { ...stamp, id }] },
      }));
      return id;
    },

    updateStamp: (id, patch, live = false) =>
      set((s) => ({
        ...(live ? {} : pushHistory(s)),
        scene: {
          ...s.scene,
          stamps: s.scene.stamps.map((t) => {
            if (t.id !== id) return t;
            const next = { ...t, ...patch };
            return { ...next, scale: clamp(next.scale, MARKER_SCALE_MIN, MARKER_SCALE_MAX) };
          }),
        },
      })),

    removeMarker: (target) =>
      set((s) => ({
        ...pushHistory(s),
        selection: null,
        scene:
          target.type === "troop"
            ? { ...s.scene, troops: s.scene.troops.filter((t) => t.id !== target.id) }
            : { ...s.scene, stamps: s.scene.stamps.filter((t) => t.id !== target.id) },
      })),

    setCamera: (camera) => set({ camera }),

    captureKeyframe: () => {
      const id = createId("kf");
      set((s) => {
        const at = s.keyframes.findIndex((k) => k.id === s.activeKeyframeId);
        // Paused between two keyframes: slot in there and share out the segment's
        // time, so everything after it keeps its place on the timeline.
        const segment = Math.floor(s.playback.position);
        const fraction = s.playback.position - segment;
        const split = s.keyframes[segment];
        const between =
          split !== undefined && segment < s.keyframes.length - 1 && fraction > 0.02 && fraction < 0.98;

        const index = between ? segment + 1 : at === -1 ? s.keyframes.length : at + 1;
        const keyframe: Keyframe = {
          id,
          scene: s.scene,
          camera: s.camera,
          transitionMs: between
            ? Math.max(200, Math.round(split.transitionMs * (1 - fraction)))
            : DEFAULT_TRANSITION_MS,
        };
        const keyframes = [...s.keyframes];
        if (between) {
          keyframes[segment] = {
            ...split,
            transitionMs: Math.max(200, Math.round(split.transitionMs * fraction)),
          };
        }
        keyframes.splice(index, 0, keyframe);
        return {
          keyframes,
          activeKeyframeId: id,
          playback: { ...s.playback, status: "stopped", position: index },
        };
      });
      return id;
    },

    updateKeyframe: (id) =>
      set((s) => ({
        keyframes: s.keyframes.map((k) =>
          k.id === id ? { ...k, scene: s.scene, camera: s.camera } : k,
        ),
        activeKeyframeId: id,
      })),

    setKeyframeTransition: (id, transitionMs) =>
      set((s) => ({
        keyframes: s.keyframes.map((k) =>
          k.id === id ? { ...k, transitionMs: clamp(Math.round(transitionMs), 200, 30_000) } : k,
        ),
      })),

    duplicateKeyframe: (id) =>
      set((s) => {
        const index = s.keyframes.findIndex((k) => k.id === id);
        const source = s.keyframes[index];
        if (!source) return s;
        const copy: Keyframe = { ...source, id: createId("kf") };
        const keyframes = [...s.keyframes];
        keyframes.splice(index + 1, 0, copy);
        return { keyframes, activeKeyframeId: copy.id };
      }),

    removeKeyframe: (id) =>
      set((s) => {
        const index = s.keyframes.findIndex((k) => k.id === id);
        if (index === -1) return s;
        const keyframes = s.keyframes.filter((k) => k.id !== id);
        const neighbour = keyframes[Math.min(index, keyframes.length - 1)];
        const position = clamp(s.playback.position, 0, Math.max(0, keyframes.length - 1));
        return {
          keyframes,
          activeKeyframeId: s.activeKeyframeId === id ? (neighbour?.id ?? null) : s.activeKeyframeId,
          playback: {
            ...s.playback,
            status: Number.isInteger(position) ? "stopped" : "paused",
            position,
          },
        };
      }),

    moveKeyframe: (id, toIndex) =>
      set((s) => {
        const moving = s.keyframes.find((k) => k.id === id);
        if (!moving) return s;
        const keyframes = s.keyframes.filter((k) => k.id !== id);
        keyframes.splice(clamp(toIndex, 0, keyframes.length), 0, moving);
        // Dropped where it was picked up.
        return keyframes.every((k, i) => k === s.keyframes[i]) ? s : { keyframes };
      }),

    setPlayback: (patch) => set((s) => ({ playback: { ...s.playback, ...patch } })),
    showScene: (scene) => set({ scene }),

    exportProject: () => {
      const s = get();
      return {
        format: PROJECT_FORMAT,
        version: PROJECT_VERSION,
        name: s.projectName,
        savedAt: new Date().toISOString(),
        factions: s.factions,
        scene: s.scene,
        camera: s.camera,
        keyframes: s.keyframes,
        settings: s.settings,
      };
    },

    loadProject: (project) =>
      set((s) => ({
        ...freshState(),
        projectName: project.name || "Untitled war",
        factions: project.factions,
        scene: project.scene,
        camera: project.camera,
        keyframes: project.keyframes,
        activeKeyframeId: project.keyframes.find((k) => k.scene === project.scene)?.id ?? null,
        settings: { ...DEFAULT_SETTINGS, ...project.settings },
        activeFactionId: project.factions[0]?.id ?? "red",
        cinema: s.cinema,
        toasts: s.toasts,
        projectEpoch: s.projectEpoch + 1,
      })),

    newProject: () =>
      set((s) => ({ ...freshState(), toasts: s.toasts, projectEpoch: s.projectEpoch + 1 })),

    toast: (tone, message) =>
      set((s) => ({ toasts: [...s.toasts.slice(-2), { id: createId("toast"), tone, message }] })),
    dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
  })),
);

export const selectActiveFaction = (s: WarStore): Faction | undefined =>
  s.factions.find((f) => f.id === s.activeFactionId);
