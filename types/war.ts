import type { Feature, FeatureCollection, MultiPolygon, Polygon, Position } from "geojson";

/* ------------------------------------------------------------------ */
/* Geometry                                                            */
/* ------------------------------------------------------------------ */

export type LngLat = [number, number];

/** Anything Turf accepts or returns as an area. */
export type AreaFeature = Feature<Polygon | MultiPolygon>;

/**
 * Territory is ALWAYS stored as a normalized MultiPolygon, or `null` when the
 * faction holds no land (e.g. `turf.difference` returned null: total annexation).
 */
export type Territory = MultiPolygon | null;

export type FactionId = string;

/** Keys are faction ids. A missing key means the same as `null`. */
export type TerritoryMap = Record<FactionId, Territory>;

/* ------------------------------------------------------------------ */
/* Factions                                                            */
/* ------------------------------------------------------------------ */

/** A flag is either an ISO code served by flagcdn.com, or a custom image. */
export interface Flag {
  id: string;
  label: string;
  /** Lowercase flagcdn code such as "de", "gb-sct". Null for custom images. */
  code: string | null;
  /** Remote URL or data URL. Takes priority over `code` when present. */
  src: string | null;
}

export interface Faction {
  id: FactionId;
  name: string;
  /** Territory fill, hex. */
  fill: string;
  /** Glowing border, hex. */
  border: string;
  flag: Flag;
  /** Set when this faction is a vassal. Its flag is tucked under the overlord. */
  overlordId: FactionId | null;
  /** Whether it gets its own lead row in the Casualties HUD. */
  hudVisible: boolean;
}

/* ------------------------------------------------------------------ */
/* Scene: everything a keyframe captures                               */
/* ------------------------------------------------------------------ */

export interface TroopMarker {
  id: string;
  factionId: FactionId | null;
  position: LngLat;
  value: number;
  /** Degrees, clamped to -60..60. */
  rotation: number;
  /** 0.5..2.5 */
  scale: number;
  /** Only while a battle is shown: 0..1 as it comes and goes. */
  opacity?: number;
}

export type StampKind =
  | "explosion"
  | "clash"
  | "aircraft"
  | "tank"
  | "ship"
  | "artillery"
  | "infantry"
  | "siege";

export interface BattleStamp {
  id: string;
  kind: StampKind;
  position: LngLat;
  /** Degrees, -180..180. */
  rotation: number;
  /** 0.5..2.5 */
  scale: number;
  /** Only while a battle is shown: 0..1 as it comes and goes. */
  opacity?: number;
}

export interface PipMedia {
  /** Remote URL or data URL. */
  src: string;
  caption: string;
}

/** A line of news across the bottom of the picture. */
export interface Headline {
  text: string;
  flag: Flag | null;
}

export interface Scene {
  /** Free text. When it parses as a date it is rolled day by day in playback. */
  date: string;
  territories: TerritoryMap;
  casualties: Record<FactionId, number>;
  /** Coalition sub-flags per lead faction. Part of the scene so allies can join mid-war. */
  allies: Record<FactionId, Flag[]>;
  troops: TroopMarker[];
  stamps: BattleStamp[];
  pip: PipMedia | null;
  headline?: Headline | null;
}

export interface CameraPose {
  center: LngLat;
  zoom: number;
  bearing: number;
  pitch: number;
}

export interface Keyframe {
  id: string;
  scene: Scene;
  camera: CameraPose;
  /** Time at 1x to travel from this keyframe to the next one. */
  transitionMs: number;
}

/* ------------------------------------------------------------------ */
/* Editor state                                                        */
/* ------------------------------------------------------------------ */

export type ToolId = "pan" | "country" | "brush" | "troops" | "stamp";
export type ProjectionMode = "mercator" | "globe";
export type PlaybackSpeed = 1 | 2 | 4;

export interface BrushSettings {
  /** 10..250 */
  radiusKm: number;
  /** "erase" returns land to neutral. */
  mode: "paint" | "erase";
  /** Clip the brush to land so fronts hug the coastline. */
  landOnly: boolean;
}

export interface TroopToolSettings {
  value: number;
  opposingValue: number;
  /** Place two opposing counters, one on each side of the front. */
  paired: boolean;
  /** Rotate new counters parallel to the nearest frontline. */
  autoAlign: boolean;
}

export interface ProjectSettings {
  projection: ProjectionMode;
  showAtmosphere: boolean;
  showBorders: boolean;
  /** Auto-increment casualties while painting. */
  autoCasualties: boolean;
  /** Casualties per km² taken, for the side advancing. */
  attackerLossPerKm2: number;
  /** Casualties per km² given up, for the side losing land. */
  defenderLossPerKm2: number;
  /** Move the camera between keyframe camera poses in playback. */
  followCamera: boolean;
  /** Animate fronts advancing between keyframes instead of cutting. */
  morphFronts: boolean;
  /** Keep the small imagery credit visible in cinema mode. */
  cinemaCredit: boolean;
}

export type PlaybackStatus = "stopped" | "playing" | "paused";

export interface PlaybackState {
  status: PlaybackStatus;
  /** Float index into keyframes: 1.5 is halfway between keyframes 1 and 2. */
  position: number;
  speed: PlaybackSpeed;
  loop: boolean;
}

export interface Toast {
  id: string;
  tone: "info" | "success" | "error";
  message: string;
}

export type Selection =
  | { type: "troop"; id: string }
  | { type: "stamp"; id: string }
  | null;

/* ------------------------------------------------------------------ */
/* Project file                                                        */
/* ------------------------------------------------------------------ */

export const PROJECT_FORMAT = "frontline-studio" as const;
export const PROJECT_VERSION = 1 as const;

export interface ProjectFile {
  format: typeof PROJECT_FORMAT;
  version: typeof PROJECT_VERSION;
  name: string;
  savedAt: string;
  factions: Faction[];
  scene: Scene;
  camera: CameraPose;
  keyframes: Keyframe[];
  settings: ProjectSettings;
}

/* ------------------------------------------------------------------ */
/* Country data                                                        */
/* ------------------------------------------------------------------ */

export interface CountryProps {
  /** Stable id, unique per country feature. */
  id: string;
  name: string;
  /** Lowercase ISO alpha-2 usable with flagcdn, or null when there is none. */
  iso2: string | null;
}

export type CountryFeature = Feature<Polygon | MultiPolygon, CountryProps>;
export type CountryCollection = FeatureCollection<Polygon | MultiPolygon, CountryProps>;

/* ------------------------------------------------------------------ */
/* Geometry engine contract (implemented in lib/geoClient.ts)          */
/* ------------------------------------------------------------------ */

export interface StrokeOptions {
  /** Receives the land. `null` erases to neutral. */
  factionId: FactionId | null;
  radiusKm: number;
  landOnly: boolean;
}

export interface TerritoryUpdate {
  /** Only the factions whose geometry changed. */
  changed: TerritoryMap;
  /** Newly acquired area since the previous update, km². */
  gainedKm2: number;
  /** Area each other faction gave up since the previous update, km². */
  lostKm2: Record<FactionId, number>;
}

export interface StrokeSession {
  /** Queue pointer positions. Safe to call many times per frame: work is coalesced. */
  extend(points: Position[]): void;
  /** Resolves once every queued point has been applied and reported. */
  end(): Promise<void>;
}

export interface GeoClient {
  /** Provide the land mask used by `landOnly`. Call once countries have loaded. */
  setLand(countries: CountryCollection): void;
  beginStroke(
    territories: TerritoryMap,
    options: StrokeOptions,
    onUpdate: (update: TerritoryUpdate) => void,
  ): StrokeSession;
  /** Give `area` to a faction (or to nobody) and subtract it from everyone else. */
  assignArea(
    territories: TerritoryMap,
    factionId: FactionId | null,
    area: Polygon | MultiPolygon,
  ): Promise<TerritoryUpdate>;
  /**
   * In-between territory states, exclusive of both ends, `steps` long.
   * Runs on its own worker so it never stalls painting.
   */
  computeTransition(from: TerritoryMap, to: TerritoryMap, steps: number): Promise<TerritoryMap[]>;
  dispose(): void;
}
