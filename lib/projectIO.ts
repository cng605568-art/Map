import type { MultiPolygon, Position } from "geojson";
import { windingOf, wrapPolygon } from "@/lib/antimeridian";
import {
  DEFAULT_CAMERA,
  DEFAULT_SETTINGS,
  DEFAULT_TRANSITION_MS,
  EMPTY_SCENE,
  FACTION_PALETTE,
  MARKER_ROTATION_LIMIT,
  MARKER_SCALE_MAX,
  MARKER_SCALE_MIN,
} from "@/lib/constants";
import { clamp, createId, isHexColor } from "@/lib/utils";
import { useWarStore } from "@/store/warStore";
import type {
  BattleStamp,
  CameraPose,
  Faction,
  FactionId,
  Flag,
  Keyframe,
  LngLat,
  Headline,
  PipMedia,
  ProjectFile,
  ProjectSettings,
  Scene,
  StampKind,
  Territory,
  TerritoryMap,
  TroopMarker,
} from "@/types/war";
import { PROJECT_FORMAT, PROJECT_VERSION } from "@/types/war";

/*
 * File layout. Keyframes share most of their geometry in memory, so the file
 * keeps every distinct shape, territory map, scene and embedded image once, in
 * pools, and refers to them by index. Shapes in turn are lists of polygons from a
 * pool: a moving front redraws the mainland, but the same islands come along every
 * time. Reading it back rebuilds the sharing: undo, playback and the map all rely
 * on "same object" meaning "unchanged".
 *
 * Files with everything written inline (the plain `ProjectFile` shape) load too.
 */

const MAX_FILE_BYTES = 250 * 1024 * 1024;
const COORDINATE_DECIMALS = 1e5;
const POOLED_IMAGE = "image:";

const STAMP_KINDS: readonly StampKind[] = [
  "explosion",
  "clash",
  "aircraft",
  "tank",
  "ship",
  "artillery",
  "infantry",
  "siege",
];

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/* ------------------------------------------------------------------ */
/* Export                                                              */
/* ------------------------------------------------------------------ */

/** Hands out one index per distinct value, by identity. */
class Pool<Value, Stored> {
  readonly items: Stored[] = [];
  private readonly indices = new Map<Value, number>();

  constructor(private readonly write: (value: Value) => Stored) {}

  add(value: Value): number {
    const known = this.indices.get(value);
    if (known !== undefined) return known;
    // Written first, so anything it pools itself never takes this index.
    const stored = this.write(value);
    const index = this.items.push(stored) - 1;
    this.indices.set(value, index);
    return index;
  }
}

function roundCoordinate(value: number): number {
  return Math.round(value * COORDINATE_DECIMALS) / COORDINATE_DECIMALS;
}

/** Rounds, and drops points that the rounding made identical to the previous one. */
function compactRing(ring: Position[]): Position[] {
  const result: Position[] = [];
  let last: Position | undefined;
  for (const [lng = 0, lat = 0] of ring) {
    const next = [roundCoordinate(lng), roundCoordinate(lat)];
    if (last && last[0] === next[0] && last[1] === next[1]) continue;
    result.push(next);
    last = next;
  }
  return result;
}

function compactPolygons(polygons: Position[][][]): Position[][][] {
  return polygons.flatMap((polygon) => {
    const [outer, ...holes] = polygon.map(compactRing);
    // A closed triangle needs four positions; anything less has collapsed.
    if (!outer || outer.length < 4) return [];
    return [[outer, ...holes.filter((hole) => hole.length >= 4)]];
  });
}

export function exportProjectFile(project: ProjectFile): string {
  const images = new Pool<string, string>((src) => src);
  // By value: painting rebuilds a shape's polygons, also those it left unchanged.
  const polygons = new Pool<string, string>((text) => text);
  const shapes = new Pool<MultiPolygon, number[]>((shape) =>
    compactPolygons(shape.coordinates).map((polygon) => polygons.add(JSON.stringify(polygon))),
  );
  const territoryMaps = new Pool<TerritoryMap, Record<FactionId, number>>((map) => {
    const stored: Record<FactionId, number> = {};
    for (const [id, territory] of Object.entries(map)) {
      if (territory) stored[id] = shapes.add(territory);
    }
    return stored;
  });

  const poolSrc = (src: string) =>
    src.startsWith("data:") ? `${POOLED_IMAGE}${images.add(src)}` : src;
  const writeFlag = (flag: Flag) => (flag.src ? { ...flag, src: poolSrc(flag.src) } : flag);
  const writePosition = ([lng, lat]: LngLat) => [roundCoordinate(lng), roundCoordinate(lat)];

  const scenes = new Pool<Scene, JsonObject>((scene) => ({
    date: scene.date,
    territories: territoryMaps.add(scene.territories),
    casualties: Object.fromEntries(
      Object.entries(scene.casualties).map(([id, value]) => [id, Math.round(value)]),
    ),
    allies: Object.fromEntries(
      Object.entries(scene.allies).map(([id, flags]) => [id, flags.map(writeFlag)]),
    ),
    troops: scene.troops.map((t) => ({ ...t, position: writePosition(t.position) })),
    stamps: scene.stamps.map((s) => ({ ...s, position: writePosition(s.position) })),
    pip: scene.pip && { ...scene.pip, src: poolSrc(scene.pip.src) },
    ...(scene.headline && {
      headline: {
        ...scene.headline,
        flag: scene.headline.flag && writeFlag(scene.headline.flag),
      },
    }),
  }));

  const head = {
    format: project.format,
    version: project.version,
    name: project.name,
    savedAt: project.savedAt,
    settings: project.settings,
    camera: project.camera,
    factions: project.factions.map((f) => ({ ...f, flag: writeFlag(f.flag) })),
    scene: scenes.add(project.scene),
    keyframes: project.keyframes.map((k) => ({ ...k, scene: scenes.add(k.scene) })),
  };
  const pools = {
    scenes: scenes.items,
    territories: territoryMaps.items,
    shapes: shapes.items,
    images: images.items,
  };
  // The polygons are JSON already, and by far the largest part of the file.
  const withoutPolygons = JSON.stringify({ ...head, pools });
  return `${withoutPolygons.slice(0, -2)},"polygons":[${polygons.items.join()}]}}`;
}

/* ------------------------------------------------------------------ */
/* Reading: small coercions                                            */
/* ------------------------------------------------------------------ */

function readNumber(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === "number" && Number.isFinite(value) ? clamp(value, min, max) : fallback;
}

function readText(value: unknown, fallback: string, maxLength = 200): string {
  return typeof value === "string" ? value.slice(0, maxLength) : fallback;
}

function readBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function wrapDegrees(value: number): number {
  return ((((value + 180) % 360) + 360) % 360) - 180;
}

/** Records are keyed by id, where "constructor" or "__proto__" would find something else. */
function isUsableId(value: unknown): value is string {
  return typeof value === "string" && value !== "" && !(value in Object.prototype);
}

/** Ids must be present and unique within their list. */
function readId(value: unknown, prefix: string, taken: Set<string>): string {
  const id = isUsableId(value) && !taken.has(value) ? value : createId(prefix);
  taken.add(id);
  return id;
}

/** Only web images and embedded images may be shown; anything else is dropped. */
function readImageSrc(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const src = value.trim();
  if (/^data:image\/[a-z0-9.+-]+[;,]/i.test(src)) return src;
  if (!/^https?:\/\//i.test(src)) return null;
  try {
    return new URL(src).href;
  } catch {
    return null;
  }
}

function readPosition(value: unknown): LngLat | null {
  if (!Array.isArray(value)) return null;
  const [lng, lat] = value as unknown[];
  if (typeof lng !== "number" || typeof lat !== "number") return null;
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
  return [lng >= -180 && lng <= 180 ? lng : wrapDegrees(lng), clamp(lat, -90, 90)];
}

/* ------------------------------------------------------------------ */
/* Reading: geometry                                                   */
/* ------------------------------------------------------------------ */

function damaged(what: string): Error {
  return new Error(`This project file is damaged: ${what}.`);
}

function readRing(value: unknown): Position[] | null {
  if (!Array.isArray(value)) throw damaged("a territory outline is not readable");
  const ring: Position[] = [];
  for (const point of value as unknown[]) {
    const [lng, lat] = Array.isArray(point) ? (point as unknown[]) : [];
    if (
      typeof lng !== "number" ||
      typeof lat !== "number" ||
      !Number.isFinite(lng) ||
      !Number.isFinite(lat)
    ) {
      throw damaged("a territory outline has a point without coordinates");
    }
    // One extra world either way: outlines may run past the antimeridian.
    ring.push([clamp(lng, -540, 540), clamp(lat, -90, 90)]);
  }
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (first && last && (first[0] !== last[0] || first[1] !== last[1])) ring.push([...first]);
  return ring.length >= 4 ? ring : null;
}

/** The geometry code relies on RFC 7946 winding, which many other tools do not write. */
function wound(ring: Position[], counterClockwise: boolean): Position[] {
  return windingOf(ring) > 0 === counterClockwise ? ring : ring.reverse();
}

/** Several polygons when the source runs across the ±180° edge of the map. */
function readPolygon(value: unknown): Position[][][] {
  if (!Array.isArray(value)) throw damaged("a territory outline is not readable");
  const [outer, ...holes] = (value as unknown[]).map(readRing);
  if (!outer) return [];
  return wrapPolygon([
    wound(outer, true),
    ...holes.filter((hole) => hole !== null).map((hole) => wound(hole, false)),
  ]);
}

/* ------------------------------------------------------------------ */
/* Reading: project                                                    */
/* ------------------------------------------------------------------ */

/**
 * Resolves pool references and remembers what each raw value became, so that a
 * value used twice in the source is one object in the result.
 */
class Reader {
  private readonly pools: JsonObject;
  private readonly memo = new Map<unknown, unknown>();
  private readonly pipsBySrc = new Map<string, PipMedia[]>();

  constructor(
    root: JsonObject,
    /** From ids as written in the file to the ids in use. */
    private readonly factionIds: ReadonlyMap<string, FactionId>,
  ) {
    this.pools = isObject(root.pools) ? root.pools : {};
  }

  private resolve(
    pool: "scenes" | "territories" | "shapes" | "polygons",
    value: unknown,
  ): unknown {
    if (typeof value !== "number") return value;
    const items = this.pools[pool];
    const item = Array.isArray(items) ? (items as unknown[])[value] : undefined;
    if (item === undefined) throw damaged("part of its map data is missing");
    return item;
  }

  private once<T>(raw: unknown, read: () => T): T {
    if (typeof raw !== "object" || raw === null) return read();
    if (this.memo.has(raw)) return this.memo.get(raw) as T;
    const value = read();
    this.memo.set(raw, value);
    return value;
  }

  imageSrc(value: unknown): string | null {
    if (typeof value === "string" && value.startsWith(POOLED_IMAGE)) {
      const images = this.pools.images;
      const index = Number(value.slice(POOLED_IMAGE.length));
      return readImageSrc(Array.isArray(images) ? (images as unknown[])[index] : null);
    }
    return readImageSrc(value);
  }

  flag(value: unknown): Flag {
    const raw = isObject(value) ? value : {};
    const code = typeof raw.code === "string" ? raw.code.toLowerCase() : "";
    return {
      id: readText(raw.id, "") || createId("flag"),
      label: readText(raw.label, "") || "Flag",
      code: /^[a-z]{2}(-[a-z]{2,3})?$/.test(code) ? code : null,
      src: this.imageSrc(raw.src),
    };
  }

  private polygons(value: unknown): Territory {
    if (!Array.isArray(value)) throw damaged("a territory has no outline");
    const coordinates = (value as unknown[]).flatMap((entry) => {
      const raw = this.resolve("polygons", entry);
      return this.once(raw, () => readPolygon(raw));
    });
    return coordinates.length > 0 ? { type: "MultiPolygon", coordinates } : null;
  }

  /** Accepts Polygon, MultiPolygon, a Feature around either, or bare polygons from the pool. */
  private territory(value: unknown): Territory {
    if (value === null || value === undefined) return null;
    if (Array.isArray(value)) return this.polygons(value);
    if (!isObject(value)) throw damaged("a territory is not a shape");
    if (value.type === "Feature") return this.territory(value.geometry);
    if (value.type === "MultiPolygon") return this.polygons(value.coordinates);
    if (value.type === "Polygon") return this.polygons([value.coordinates]);
    throw damaged("a territory is not a polygon");
  }

  private territories(value: unknown): TerritoryMap {
    const raw = this.resolve("territories", value ?? {});
    if (!isObject(raw)) throw damaged("its territories are not readable");
    return this.once(raw, () => {
      const result: TerritoryMap = {};
      for (const [written, entry] of Object.entries(raw)) {
        const id = this.factionIds.get(written);
        if (id === undefined) continue;
        const shape = this.resolve("shapes", entry);
        result[id] = this.once(shape, () => this.territory(shape));
      }
      return result;
    });
  }

  private casualties(value: unknown): Record<FactionId, number> {
    const raw = isObject(value) ? value : {};
    const result: Record<FactionId, number> = {};
    for (const [written, count] of Object.entries(raw)) {
      const id = this.factionIds.get(written);
      if (id !== undefined) result[id] = readNumber(count, 0, 0, Number.MAX_SAFE_INTEGER);
    }
    return result;
  }

  private allies(value: unknown): Record<FactionId, Flag[]> {
    const raw = isObject(value) ? value : {};
    const result: Record<FactionId, Flag[]> = {};
    for (const [written, flags] of Object.entries(raw)) {
      const id = this.factionIds.get(written);
      if (id === undefined || !Array.isArray(flags)) continue;
      const taken = new Set<string>();
      result[id] = (flags as unknown[]).map((entry) => {
        const flag = this.flag(entry);
        return { ...flag, id: readId(flag.id, "flag", taken) };
      });
    }
    return result;
  }

  private troops(value: unknown): TroopMarker[] {
    const taken = new Set<string>();
    return (Array.isArray(value) ? (value as unknown[]) : []).flatMap((entry) => {
      const raw = isObject(entry) ? entry : {};
      const position = readPosition(raw.position);
      if (!position) return [];
      return [
        {
          id: readId(raw.id, "troop", taken),
          factionId: this.factionIds.get(readText(raw.factionId, "")) ?? null,
          position,
          value: Math.round(readNumber(raw.value, 0, 0, Number.MAX_SAFE_INTEGER)),
          rotation: readNumber(raw.rotation, 0, -MARKER_ROTATION_LIMIT, MARKER_ROTATION_LIMIT),
          scale: readNumber(raw.scale, 1, MARKER_SCALE_MIN, MARKER_SCALE_MAX),
        },
      ];
    });
  }

  private stamps(value: unknown): BattleStamp[] {
    const taken = new Set<string>();
    return (Array.isArray(value) ? (value as unknown[]) : []).flatMap((entry) => {
      const raw = isObject(entry) ? entry : {};
      const position = readPosition(raw.position);
      const kind = STAMP_KINDS.find((known) => known === raw.kind);
      if (!position || !kind) return [];
      return [
        {
          id: readId(raw.id, "stamp", taken),
          kind,
          position,
          rotation: readNumber(raw.rotation, 0, -180, 180),
          scale: readNumber(raw.scale, 1, MARKER_SCALE_MIN, MARKER_SCALE_MAX),
        },
      ];
    });
  }

  private pip(value: unknown): PipMedia | null {
    if (!isObject(value)) return null;
    const src = this.imageSrc(value.src);
    if (!src) return null;
    const caption = readText(value.caption, "");
    // One object per picture, so an embedded image is autosaved once, not once per keyframe.
    const known = this.pipsBySrc.get(src) ?? [];
    this.pipsBySrc.set(src, known);
    const match = known.find((pip) => pip.caption === caption);
    if (match) return match;
    const pip: PipMedia = { src, caption };
    known.push(pip);
    return pip;
  }

  scene(value: unknown): Scene {
    const raw = this.resolve("scenes", value);
    if (!isObject(raw)) throw damaged("one of its scenes is not readable");
    const headline = this.headline(raw.headline);
    return this.once(raw, () => ({
      date: readText(raw.date, EMPTY_SCENE.date),
      territories: this.territories(raw.territories),
      casualties: this.casualties(raw.casualties),
      allies: this.allies(raw.allies),
      troops: this.troops(raw.troops),
      stamps: this.stamps(raw.stamps),
      pip: this.pip(raw.pip),
      ...(headline && { headline }),
    }));
  }

  private headline(value: unknown): Headline | null {
    const raw = isObject(value) ? value : {};
    const text = readText(raw.text, "", 120);
    return text ? { text, flag: raw.flag ? this.flag(raw.flag) : null } : null;
  }
}

function readCamera(value: unknown, fallback: CameraPose): CameraPose {
  const raw = isObject(value) ? value : {};
  const center = readPosition(raw.center);
  return {
    center: center ? [center[0], clamp(center[1], -85, 85)] : fallback.center,
    zoom: readNumber(raw.zoom, fallback.zoom, 0, 22),
    bearing: wrapDegrees(readNumber(raw.bearing, fallback.bearing, -1e6, 1e6)),
    pitch: readNumber(raw.pitch, fallback.pitch, 0, 85),
  };
}

function readSettings(value: unknown): ProjectSettings {
  const raw = isObject(value) ? value : {};
  const d = DEFAULT_SETTINGS;
  const { projection } = raw;
  return {
    projection: projection === "globe" || projection === "mercator" ? projection : d.projection,
    showAtmosphere: readBoolean(raw.showAtmosphere, d.showAtmosphere),
    showBorders: readBoolean(raw.showBorders, d.showBorders),
    autoCasualties: readBoolean(raw.autoCasualties, d.autoCasualties),
    attackerLossPerKm2: readNumber(raw.attackerLossPerKm2, d.attackerLossPerKm2, 0, 1000),
    defenderLossPerKm2: readNumber(raw.defenderLossPerKm2, d.defenderLossPerKm2, 0, 1000),
    followCamera: readBoolean(raw.followCamera, d.followCamera),
    morphFronts: readBoolean(raw.morphFronts, d.morphFronts),
    cinemaCredit: readBoolean(raw.cinemaCredit, d.cinemaCredit),
  };
}

/** Every overlord must exist, and following overlords must end somewhere. */
function withoutBrokenOverlords(factions: Faction[]): Faction[] {
  const byId = new Map(factions.map((f) => [f.id, f]));
  for (const faction of byId.values()) {
    const seen = new Set([faction.id]);
    let overlordId = faction.overlordId;
    while (overlordId !== null) {
      const overlord = byId.get(overlordId);
      if (!overlord || seen.has(overlordId)) {
        byId.set(faction.id, { ...faction, overlordId: null });
        break;
      }
      seen.add(overlordId);
      overlordId = overlord.overlordId;
    }
  }
  return [...byId.values()];
}

/**
 * Turns untrusted data into a valid project: from a parsed file, or from the
 * autosave database. Objects used more than once stay shared.
 */
export function normalizeProject(root: unknown): ProjectFile {
  if (!isObject(root) || root.format !== PROJECT_FORMAT) {
    throw new Error("This file is not a Frontline Studio project.");
  }
  if (typeof root.version !== "number" || root.version < 1) throw damaged("it has no version");
  if (root.version > PROJECT_VERSION) {
    throw new Error("This project was saved by a newer version of Frontline Studio.");
  }

  const rawFactions = Array.isArray(root.factions) ? root.factions.filter(isObject) : [];
  if (rawFactions.length === 0) throw damaged("it has no factions");
  const taken = new Set<string>();
  const factionIds = rawFactions.map((raw) => readId(raw.id, "faction", taken));
  const idsInUse = new Map<string, FactionId>();
  rawFactions.forEach(({ id: written }, i) => {
    const id = factionIds[i];
    // Of two factions with one id, the first keeps the land.
    if (typeof written === "string" && id && !idsInUse.has(written)) idsInUse.set(written, id);
  });
  const reader = new Reader(root, idsInUse);

  const factions = withoutBrokenOverlords(
    rawFactions.map((raw, i) => {
      const palette = FACTION_PALETTE[i % FACTION_PALETTE.length];
      const colour = (value: unknown, fallback = "#475569") =>
        typeof value === "string" && isHexColor(value) ? value : fallback;
      const overlordId = idsInUse.get(readText(raw.overlordId, "")) ?? null;
      return {
        id: factionIds[i] ?? createId("faction"),
        name: readText(raw.name, "") || `Faction ${i + 1}`,
        fill: colour(raw.fill, palette?.fill),
        border: colour(raw.border, palette?.border),
        flag: reader.flag(raw.flag),
        overlordId,
        hudVisible: readBoolean(raw.hudVisible, overlordId === null),
      };
    }),
  );

  const camera = readCamera(root.camera, DEFAULT_CAMERA);
  const keyframeIds = new Set<string>();
  const rawKeyframes = Array.isArray(root.keyframes) ? (root.keyframes as unknown[]) : [];
  const keyframes = rawKeyframes.map((entry): Keyframe => {
    if (!isObject(entry)) throw damaged("one of its keyframes is not readable");
    return {
      id: readId(entry.id, "kf", keyframeIds),
      scene: reader.scene(entry.scene),
      camera: readCamera(entry.camera, camera),
      transitionMs: Math.round(readNumber(entry.transitionMs, DEFAULT_TRANSITION_MS, 200, 30_000)),
    };
  });

  return {
    format: PROJECT_FORMAT,
    version: PROJECT_VERSION,
    name: readText(root.name, "").trim() || "Untitled war",
    savedAt: readText(root.savedAt, "") || new Date().toISOString(),
    factions,
    scene:
      root.scene === undefined || root.scene === null
        ? (keyframes[0]?.scene ?? EMPTY_SCENE)
        : reader.scene(root.scene),
    camera,
    keyframes,
    settings: readSettings(root.settings),
  };
}

/**
 * Inline files repeat a shape in every keyframe that uses it. Merging equal
 * values gives them the sharing that pooled files have from the start.
 */
function shareEqualParts(root: JsonObject): JsonObject {
  const known = new Map<string, unknown>();
  const share = (value: unknown): unknown => {
    if (typeof value !== "object" || value === null) return value;
    const key = JSON.stringify(value);
    const match = known.get(key);
    if (match !== undefined) return match;
    known.set(key, value);
    return value;
  };
  const shareScene = (value: unknown): unknown => {
    if (!isObject(value)) return value;
    const territories = isObject(value.territories)
      ? share(
          Object.fromEntries(
            Object.entries(value.territories).map(([id, shape]) => [id, share(shape)]),
          ),
        )
      : value.territories;
    return share({ ...value, territories });
  };
  return {
    ...root,
    scene: shareScene(root.scene),
    keyframes: Array.isArray(root.keyframes)
      ? (root.keyframes as unknown[]).map((entry) =>
          isObject(entry) ? { ...entry, scene: shareScene(entry.scene) } : entry,
        )
      : root.keyframes,
  };
}

/** Reads a project file. Throws an Error with a message fit to show the user. */
export function parseProjectFile(text: string): ProjectFile {
  if (text.trim() === "") throw new Error("This file is empty.");
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch {
    throw new Error("This file is not a readable project. It may be cut off or not JSON.");
  }
  return normalizeProject(isObject(root) && !isObject(root.pools) ? shareEqualParts(root) : root);
}

/* ------------------------------------------------------------------ */
/* Browser: download and open                                          */
/* ------------------------------------------------------------------ */

/** Letters and digits of any script survive; everything a file system might refuse does not. */
export function projectFileName(name: string): string {
  const safe = name
    .normalize("NFC")
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, "-")
    .slice(0, 80)
    .replace(/^-+|-+$/g, "");
  return `${safe || "frontline-project"}.json`;
}

/** Downloads the open project, or another one that is not on screen right now. */
export function downloadProject(project = useWarStore.getState().exportProject()): void {
  const url = URL.createObjectURL(
    new Blob([exportProjectFile(project)], { type: "application/json" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = projectFileName(project.name);
  document.body.append(link);
  link.click();
  link.remove();
  // Some browsers read the blob only after the click has returned.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/**
 * Replaces the current project with one from disk. Rejects, leaving the current
 * project untouched, with a message fit to show the user.
 */
export async function importProjectFile(file: File): Promise<void> {
  if (file.size > MAX_FILE_BYTES) {
    throw new Error("This file is too large to be a Frontline Studio project.");
  }
  const project = parseProjectFile(await file.text());
  const { loadProject, toast } = useWarStore.getState();
  loadProject(project);
  toast("success", `Opened ${project.name}.`);
}
