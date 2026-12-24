import type { MultiPolygon } from "geojson";
import type {
  BattleStamp,
  CameraPose,
  FactionId,
  LngLat,
  Scene,
  Territory,
  TerritoryMap,
  TroopMarker,
} from "@/types/war";

/*
 * Pure in-between maths for playback. Everything here returns the original
 * object whenever nothing changed, because the map, markers and HUD decide what
 * to redraw by reference.
 */

const DAY_MS = 86_400_000;

/* ------------------------------------------------------------------ */
/* Dates                                                               */
/* ------------------------------------------------------------------ */

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

const ERA = "(?:\\s+(?:AD|CE))?";
const DATE_PATTERNS: readonly RegExp[] = [
  // Nov 18, 1939 / November 18th 1939 / Nov. 18, 1939
  new RegExp(
    `^(?<month>[a-z]+)\\.?\\s+(?<day>\\d{1,2})(?<ordinal>st|nd|rd|th)?,?\\s+(?<year>\\d{3,4})${ERA}$`,
    "di",
  ),
  // 18 Nov 1939 / 18th November, 1939 / 18. November 1939
  new RegExp(
    `^(?<day>\\d{1,2})(?<ordinal>st|nd|rd|th)?\\.?\\s+(?<month>[a-z]+)\\.?,?\\s+(?<year>\\d{3,4})${ERA}$`,
    "di",
  ),
  // November 1939
  new RegExp(`^(?<month>[a-z]+)\\.?,?\\s+(?<year>\\d{3,4})${ERA}$`, "di"),
  // 1939-11-18, 1939/11/18, 1939.11.18
  /^(?<year>\d{4})([-/.])(?<month>\d{1,2})\2(?<day>\d{1,2})$/d,
  // 18.11.1939. The slash form is left out: day and month order is anyone's guess.
  /^(?<day>\d{1,2})\.(?<month>\d{1,2})\.(?<year>\d{4})$/d,
  // 1939-11
  /^(?<year>\d{4})[-/](?<month>\d{1,2})$/d,
  // 1939
  new RegExp(`^(?<year>\\d{3,4})${ERA}$`, "di"),
];

type DatePart = "year" | "month" | "day" | "ordinal";

interface ParsedDate {
  /** Whole days since 1970-01-01, UTC. */
  day: number;
  /** Where each part sits in the text, so it can be swapped out in place. */
  spans: { part: DatePart; start: number; end: number }[];
}

function monthNumber(text: string): number | null {
  if (/^\d+$/.test(text)) {
    const n = Number(text);
    return n >= 1 && n <= 12 ? n : null;
  }
  const word = text.toLowerCase();
  if (word.length < 3) return null;
  const index = MONTHS.findIndex((name) => name.toLowerCase().startsWith(word));
  return index === -1 ? null : index + 1;
}

function parseDate(text: string): ParsedDate | null {
  for (const pattern of DATE_PATTERNS) {
    const match = pattern.exec(text);
    const groups = match?.groups;
    const indices = match?.indices?.groups;
    if (!groups || !indices) continue;

    const year = Number(groups.year);
    const month = groups.month === undefined ? 1 : monthNumber(groups.month);
    const day = groups.day === undefined ? 1 : Number(groups.day);
    // Date.UTC would quietly read years below 100 as 19xx.
    if (month === null || year < 100) return null;
    const time = Date.UTC(year, month - 1, day);
    const check = new Date(time);
    // Rejects overflow such as Feb 31.
    if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;

    const spans: ParsedDate["spans"] = [];
    for (const part of ["year", "month", "day", "ordinal"] as const) {
      const span = indices[part];
      if (span) spans.push({ part, start: span[0], end: span[1] });
    }
    spans.sort((a, b) => a.start - b.start);
    return { day: Math.round(time / DAY_MS), spans };
  }
  return null;
}

/**
 * Reads the usual ways of writing a date. Returns whole days since 1970-01-01
 * UTC, or null for anything else ("Autumn 1939", "218 BC").
 */
export function parseSceneDate(text: string): number | null {
  return parseDate(text.trim())?.day ?? null;
}

function matchCase(word: string, sample: string): string {
  if (sample === sample.toUpperCase()) return word.toUpperCase();
  if (sample === sample.toLowerCase()) return word.toLowerCase();
  return word;
}

function ordinalSuffix(day: number): string {
  if (day >= 11 && day <= 13) return "th";
  return ["th", "st", "nd", "rd"][day % 10] ?? "th";
}

function formatMonth(month: number, sample: string): string {
  if (/^\d/.test(sample)) return String(month).padStart(sample.length, "0");
  const name = MONTHS[month - 1] ?? "January";
  // "May" is both its own full name and its abbreviation; short is the house style.
  const isFull =
    sample.length > 3 && MONTHS.some((full) => full.toLowerCase() === sample.toLowerCase());
  const short = name === "September" && sample.length === 4 ? "Sept" : name.slice(0, 3);
  return matchCase(isFull ? name : short, sample);
}

/** Writes a day (see `parseSceneDate`) the way `sample` is written. */
export function formatSceneDate(date: number, sample: string): string {
  const source = parseDate(sample.trim()) ? sample.trim() : "Nov 18, 1939";
  const spans = parseDate(source)?.spans ?? [];
  const value = new Date(date * DAY_MS);
  const day = value.getUTCDate();

  let out = "";
  let cursor = 0;
  for (const { part, start, end } of spans) {
    const old = source.slice(start, end);
    out += source.slice(cursor, start);
    if (part === "year") out += String(value.getUTCFullYear());
    else if (part === "month") out += formatMonth(value.getUTCMonth() + 1, old);
    else if (part === "ordinal") out += matchCase(ordinalSuffix(day), old);
    else {
      const numericMonth = !/[a-z]/i.test(source);
      const padded = old.startsWith("0") || (numericMonth && old.length === 2);
      out += String(day).padStart(padded ? 2 : 1, "0");
    }
    cursor = end;
  }
  return out + source.slice(cursor);
}

/** Rolls day by day. Text that is not a date swaps at the halfway point. */
export function interpolateDate(a: string, b: string, t: number): string {
  if (a === b || t <= 0) return a;
  if (t >= 1) return b;
  const from = parseSceneDate(a);
  const to = parseSceneDate(b);
  if (from === null || to === null) return t < 0.5 ? a : b;
  const day = Math.round(from + (to - from) * t);
  if (day === from) return a;
  if (day === to) return b;
  // "May 10, 1940" does not say whether months are abbreviated; the other end might.
  const ambiguous = /(^|[^a-z])may([^a-z]|$)/i;
  return formatSceneDate(day, ambiguous.test(a) && !ambiguous.test(b) ? b : a);
}

/* ------------------------------------------------------------------ */
/* Numbers                                                             */
/* ------------------------------------------------------------------ */

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function easeInOut(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}

/** Signed difference in degrees by the short way round. */
function shortestTurn(from: number, to: number): number {
  return ((((to - from) % 360) + 540) % 360) - 180;
}

function wrapDegrees(value: number): number {
  return ((((value + 180) % 360) + 360) % 360) - 180;
}

export function interpolateCasualties(
  a: Record<FactionId, number>,
  b: Record<FactionId, number>,
  t: number,
): Record<FactionId, number> {
  if (a === b || t <= 0) return a;
  if (t >= 1) return b;
  const result: Record<FactionId, number> = {};
  let changed = false;
  for (const id of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const from = a[id] ?? 0;
    const to = b[id] ?? 0;
    result[id] = from === to ? from : Math.round(lerp(from, to, t));
    if (from !== to) changed = true;
  }
  return changed ? result : a;
}

/* ------------------------------------------------------------------ */
/* Positions and camera                                                */
/* ------------------------------------------------------------------ */

const MAX_LATITUDE = 85.051129;

function mercatorY(lat: number): number {
  const phi = (Math.min(MAX_LATITUDE, Math.max(-MAX_LATITUDE, lat)) * Math.PI) / 180;
  return Math.log(Math.tan(Math.PI / 4 + phi / 2));
}

function latitudeOf(y: number): number {
  return (Math.atan(Math.sinh(y)) * 180) / Math.PI;
}

/** A straight line as drawn on the map, across the antimeridian when that is shorter. */
function interpolatePosition(a: LngLat, b: LngLat, t: number): LngLat {
  if (a[0] === b[0] && a[1] === b[1]) return a;
  return [
    wrapDegrees(a[0] + shortestTurn(a[0], b[0]) * t),
    latitudeOf(lerp(mercatorY(a[1]), mercatorY(b[1]), t)),
  ];
}

export function isSamePose(a: CameraPose, b: CameraPose): boolean {
  return (
    a === b ||
    (a.center[0] === b.center[0] &&
      a.center[1] === b.center[1] &&
      a.zoom === b.zoom &&
      a.bearing === b.bearing &&
      a.pitch === b.pitch)
  );
}

/**
 * Eased move between two poses. The centre is tied to the zoom so that a push-in
 * closes on one fixed point of the screen, instead of drifting sideways at a
 * speed that seems to explode as the view gets closer.
 */
export function interpolateCamera(a: CameraPose, b: CameraPose, t: number): CameraPose {
  if (t <= 0 || isSamePose(a, b)) return a;
  if (t >= 1) return b;
  const k = easeInOut(t);
  const growth = (b.zoom - a.zoom) * Math.LN2;
  const travel = Math.abs(growth) < 1e-6 ? k : Math.expm1(-growth * k) / Math.expm1(-growth);
  return {
    center: interpolatePosition(a.center, b.center, travel),
    zoom: lerp(a.zoom, b.zoom, k),
    bearing: wrapDegrees(a.bearing + shortestTurn(a.bearing, b.bearing) * k),
    pitch: lerp(a.pitch, b.pitch, k),
  };
}

/* ------------------------------------------------------------------ */
/* Markers                                                             */
/* ------------------------------------------------------------------ */

type Marker = TroopMarker | BattleStamp;

/*
 * When markers that exist on one side only leave and arrive. Counters hand over
 * around the middle so a front is never without numbers for long, unless the
 * front itself decides: see `followFront`. Stamps belong to a moment: old ones
 * clear at once, new ones go off one after another.
 */
const TROOP_LEAVES = 0.35;
const TROOP_ARRIVES = 0.5;
/** A counter waiting for its front to come through still shows up by now. */
const TROOP_ARRIVES_LATEST = 0.94;
const STAMP_LEAVES = 0.12;
const STAMP_FIRST = 0.35;
const STAMP_LAST = 0.75;

function isStamp(marker: Marker): marker is BattleStamp {
  return "kind" in marker;
}

function leavesAt(marker: Marker): number {
  return isStamp(marker) ? STAMP_LEAVES : TROOP_LEAVES;
}

function arrivesAt(marker: Marker, index: number, count: number): number {
  if (!isStamp(marker)) return TROOP_ARRIVES;
  if (count === 1) return (STAMP_FIRST + STAMP_LAST) / 2;
  return lerp(STAMP_FIRST, STAMP_LAST, index / (count - 1));
}

function blendMarker<M extends Marker>(a: M, b: M, t: number): M {
  if (a === b) return a;
  const position = interpolatePosition(a.position, b.position, t);
  const rotation = isStamp(a)
    ? wrapDegrees(a.rotation + shortestTurn(a.rotation, b.rotation) * t)
    : lerp(a.rotation, b.rotation, t);
  const scale = lerp(a.scale, b.scale, t);
  const settled = t < 0.5 ? a : b;
  const still = position === a.position && a.rotation === b.rotation && a.scale === b.scale;

  if (isStamp(a) && isStamp(b)) {
    if (still && a.kind === b.kind) return a;
    return { ...settled, position, rotation, scale };
  }
  if (!isStamp(a) && !isStamp(b)) {
    if (still && a.value === b.value && a.factionId === b.factionId) return a;
    return { ...settled, position, rotation, scale, value: Math.round(lerp(a.value, b.value, t)) };
  }
  return settled;
}

/** Troops or stamps, matched by id. Keeps the order of `a`, so nothing restacks mid-move. */
export function interpolateMarkers<M extends Marker>(a: M[], b: M[], t: number): M[] {
  if (a === b || t <= 0) return a;
  if (t >= 1) return b;
  const targets = new Map(b.map((marker) => [marker.id, marker]));
  const result: M[] = [];
  for (const marker of a) {
    const target = targets.get(marker.id);
    if (target) result.push(blendMarker(marker, target, t));
    else if (t < leavesAt(marker)) result.push(marker);
    targets.delete(marker.id);
  }
  const arriving = b.filter((marker) => targets.has(marker.id));
  arriving.forEach((marker, i) => {
    if (t >= arrivesAt(marker, i, arriving.length)) result.push(marker);
  });
  const unchanged = result.length === a.length && result.every((marker, i) => marker === a[i]);
  return unchanged ? a : result;
}

/** Remembered per shape: a shape stays on screen for several frames. */
const landHolds = new WeakMap<MultiPolygon, WeakMap<TroopMarker, boolean>>();

function holds(land: Territory | undefined, troop: TroopMarker): boolean {
  if (!land) return false;
  const known = landHolds.get(land) ?? new WeakMap<TroopMarker, boolean>();
  landHolds.set(land, known);
  let inside = known.get(troop);
  if (inside === undefined) {
    inside = containsPoint(land, troop.position);
    known.set(troop, inside);
  }
  return inside;
}

/** Whether a counter stands on land of its own side. Neutrals own whatever nobody holds. */
function standsOnOwnLand(troop: TroopMarker, territories: TerritoryMap): boolean {
  if (troop.factionId !== null) return holds(territories[troop.factionId], troop);
  return !Object.values(territories).some((land) => holds(land, troop));
}

function containsPoint({ coordinates }: MultiPolygon, [x, y]: LngLat): boolean {
  let inside = false;
  for (const polygon of coordinates) {
    for (const ring of polygon) {
      for (let i = 1; i < ring.length; i++) {
        const [ax = 0, ay = 0] = ring[i - 1] ?? [];
        const [bx = 0, by = 0] = ring[i] ?? [];
        if (ay > y !== by > y && x < ax + ((bx - ax) * (y - ay)) / (by - ay)) inside = !inside;
      }
    }
  }
  return inside;
}

/**
 * Counters that leave or arrive go by the front rather than the clock: none is
 * left standing behind enemy lines, and none turns up before its land is taken.
 */
function followFront(
  troops: TroopMarker[],
  a: Scene,
  b: Scene,
  t: number,
  territories: TerritoryMap,
): TroopMarker[] {
  if (t <= 0 || t >= 1 || a.troops === b.troops) return troops;
  const before = new Set(a.troops.map((troop) => troop.id));
  const after = new Set(b.troops.map((troop) => troop.id));
  const kept = troops.filter((troop) => {
    const isLeaving = !after.has(troop.id);
    // Counters on both sides are on the move, along the way the user drew for them.
    if (!isLeaving && before.has(troop.id)) return true;
    if (!isLeaving && t >= TROOP_ARRIVES_LATEST) return true;
    const placedOn = isLeaving ? a.territories : b.territories;
    return !standsOnOwnLand(troop, placedOn) || standsOnOwnLand(troop, territories);
  });
  return kept.length === troops.length ? troops : kept;
}

/* ------------------------------------------------------------------ */
/* Scene                                                               */
/* ------------------------------------------------------------------ */

/**
 * The scene a fraction `t` of the way from `a` to `b`. Territory shapes come
 * from the caller, which has them precomputed by the geometry worker.
 */
export function interpolateScene(
  a: Scene,
  b: Scene,
  t: number,
  territories: TerritoryMap,
  /** How far the fronts are, for whatever moves along with them. */
  pace = t,
): Scene {
  if (t <= 0 && territories === a.territories) return a;
  if (t >= 1 && territories === b.territories) return b;
  // Neither coalition flags nor a picture can be half shown.
  const settled = t < 0.5 ? a : b;
  const next: Scene = {
    date: interpolateDate(a.date, b.date, t),
    territories,
    casualties: interpolateCasualties(a.casualties, b.casualties, t),
    allies: settled.allies,
    troops: followFront(interpolateMarkers(a.troops, b.troops, pace), a, b, t, territories),
    stamps: interpolateMarkers(a.stamps, b.stamps, t),
    pip: settled.pip,
    headline: settled.headline,
  };
  const unchanged = (Object.keys(next) as (keyof Scene)[]).every((key) => next[key] === a[key]);
  return unchanged ? a : next;
}
