import { feature, mesh } from "topojson-client";
import type {
  Feature,
  FeatureCollection,
  MultiLineString,
  MultiPolygon,
  Polygon,
  Position,
} from "geojson";
import type { GeometryCollection, Topology } from "topojson-specification";
import { COUNTRIES_FALLBACK_URL, COUNTRIES_URL } from "@/lib/constants";
import type { CountryCollection, CountryFeature, CountryProps } from "@/types/war";

export interface CountryData {
  countries: CountryCollection;
  /** Every outline once, so shared borders are not drawn twice as strong. */
  borders: MultiLineString;
}

const FETCH_TIMEOUT_MS = 25_000;

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

function isArea(value: unknown): value is Polygon | MultiPolygon {
  return (
    isRecord(value) &&
    (value.type === "Polygon" || value.type === "MultiPolygon") &&
    Array.isArray(value.coordinates) &&
    value.coordinates.length > 0
  );
}

function isoCode(value: unknown): string | null {
  const code = text(value)?.toLowerCase();
  return code && /^[a-z]{2}(-[a-z]{2,3})?$/.test(code) ? code : null;
}

/* ------------------------------------------------------------------ */
/* Outlines                                                            */
/* ------------------------------------------------------------------ */

/** About 200 m: in the country file the two sides of the cut are not always exactly at 180. */
const DATELINE_SLACK = 2e-3;

function onDateline(point: Position | undefined): boolean {
  return Math.abs(point?.[0] ?? 0) > 180 - DATELINE_SLACK;
}

/** Whether an area was cut at the ±180° edge of the map. */
export function touchesDateline(area: Polygon | MultiPolygon): boolean {
  return ringsOf(area).some((ring) => ring.some(onDateline));
}

/**
 * Splits a line where it runs along the ±180° edge and drops that part. The edge
 * is an artefact of the flat map: drawn, it would slice through eastern Siberia.
 */
export function openAtDateline(line: Position[]): Position[][] {
  const pieces: Position[][] = [];
  let piece: Position[] = [];
  line.forEach((point, i) => {
    if (i > 0 && onDateline(point) && onDateline(line[i - 1])) {
      if (piece.length > 1) pieces.push(piece);
      piece = [];
    }
    piece.push(point);
  });
  if (piece.length > 1) pieces.push(piece);

  const first = pieces[0];
  const last = pieces[pieces.length - 1];
  const start = line[0];
  const end = line[line.length - 1];
  const closed = start && end && start[0] === end[0] && start[1] === end[1];
  // A ring that was cut elsewhere still runs on through its first point.
  if (closed && first && last && first !== last && first[0] === start && last.at(-1) === end) {
    return [[...last, ...first.slice(1)], ...pieces.slice(1, -1)];
  }
  return pieces;
}

function ringsOf(area: Polygon | MultiPolygon): Position[][] {
  return area.type === "Polygon" ? area.coordinates : area.coordinates.flat();
}

/**
 * Countries as the map draws them. `outlined` says which feature to trace: the
 * area itself, or for one cut at ±180° a second feature with the open outline.
 */
export function withOutlines({ features }: CountryCollection): FeatureCollection {
  return {
    type: "FeatureCollection",
    features: features.flatMap(({ geometry, properties }): Feature[] => {
      const cut = touchesDateline(geometry);
      const area: Feature = {
        type: "Feature",
        properties: { ...properties, outlined: !cut },
        geometry,
      };
      if (!cut) return [area];
      return [
        area,
        {
          type: "Feature",
          properties: { ...properties, outlined: true },
          geometry: { type: "MultiLineString", coordinates: ringsOf(geometry).flatMap(openAtDateline) },
        },
      ];
    }),
  };
}

/* ------------------------------------------------------------------ */
/* Parsing                                                             */
/* ------------------------------------------------------------------ */

type CountryTopology = Topology<{ countries: GeometryCollection }>;

function isCountryTopology(value: unknown): value is CountryTopology {
  if (!isRecord(value) || value.type !== "Topology" || !Array.isArray(value.arcs)) return false;
  const countries = isRecord(value.objects) ? value.objects.countries : null;
  return (
    isRecord(countries) &&
    countries.type === "GeometryCollection" &&
    Array.isArray(countries.geometries)
  );
}

function collect(
  source: readonly unknown[],
  readProps: (properties: UnknownRecord) => CountryProps | null,
): CountryCollection {
  const features: CountryFeature[] = [];
  const used = new Set<string>();
  for (const item of source) {
    if (!isRecord(item) || !isRecord(item.properties) || !isArea(item.geometry)) continue;
    const props = readProps(item.properties);
    if (!props) continue;
    // Map feature state and hit-testing both rely on ids being unique.
    let id = props.id;
    for (let n = 2; used.has(id); n += 1) id = `${props.id}-${n}`;
    used.add(id);
    features.push({
      type: "Feature",
      properties: { ...props, id },
      geometry: item.geometry,
    });
  }
  if (features.length === 0) throw new Error("The country file has no usable outlines.");
  return { type: "FeatureCollection", features };
}

function parseTopology(json: unknown): CountryData {
  if (!isCountryTopology(json)) throw new Error("The country file is not in the expected format.");
  const shapes = feature(json, json.objects.countries);
  const countries = collect(shapes.features, (p) => {
    const id = text(p.id);
    const name = text(p.name);
    return id && name ? { id, name, iso2: isoCode(p.iso2) } : null;
  });
  const { coordinates } = mesh(json, json.objects.countries);
  return { countries, borders: asBorders(coordinates) };
}

function parseNaturalEarth(json: unknown): CountryData {
  if (!isRecord(json) || json.type !== "FeatureCollection" || !Array.isArray(json.features)) {
    throw new Error("The backup country file is not in the expected format.");
  }
  const countries = collect(json.features, (p) => {
    const id = text(p.ADM0_A3);
    const name = text(p.NAME) ?? text(p.ADMIN);
    return id && name ? { id, name, iso2: isoCode(p.ISO_A2_EH) } : null;
  });
  return { countries, borders: asBorders(outlinesOnce(countries)) };
}

function asBorders(lines: Position[][]): MultiLineString {
  return { type: "MultiLineString", coordinates: lines.flatMap(openAtDateline) };
}

/** GeoJSON repeats a shared border in both neighbours: keep each segment once. */
function outlinesOnce(countries: CountryCollection): Position[][] {
  const seen = new Set<string>();
  const lines: Position[][] = [];
  for (const { geometry } of countries.features) {
    for (const ring of ringsOf(geometry)) {
      let line: Position[] = [];
      const flush = () => {
        if (line.length > 1) lines.push(line);
        line = [];
      };
      for (let i = 1; i < ring.length; i += 1) {
        const a = ring[i - 1];
        const b = ring[i];
        if (!a || !b) continue;
        const from = `${a[0]},${a[1]}`;
        const to = `${b[0]},${b[1]}`;
        const key = from < to ? `${from}|${to}` : `${to}|${from}`;
        if (seen.has(key)) {
          flush();
          continue;
        }
        seen.add(key);
        if (line.length === 0) line.push(a);
        line.push(b);
      }
      flush();
    }
  }
  return lines;
}

/* ------------------------------------------------------------------ */
/* Loading                                                             */
/* ------------------------------------------------------------------ */

async function fetchJson(url: string): Promise<unknown> {
  const response = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

let pending: Promise<CountryData> | null = null;

async function load(): Promise<CountryData> {
  try {
    return parseTopology(await fetchJson(COUNTRIES_URL));
  } catch {
    // The bundled file is missing or damaged: the public copy is larger but equivalent.
    try {
      return parseNaturalEarth(await fetchJson(COUNTRIES_FALLBACK_URL));
    } catch (cause) {
      throw new Error(
        "Country outlines could not be loaded. The brush still works; reload the page to try again.",
        { cause },
      );
    }
  }
}

/** Loads once per session. A failure is not cached, so a later call can retry. */
export function loadCountries(): Promise<CountryData> {
  pending ??= load().catch((error: unknown) => {
    pending = null;
    throw error;
  });
  return pending;
}

/* ------------------------------------------------------------------ */
/* Hit-testing                                                         */
/* ------------------------------------------------------------------ */

function insideRings(lng: number, lat: number, rings: readonly Position[][]): boolean {
  let inside = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
      const a = ring[i];
      const b = ring[j];
      if (!a || !b) continue;
      const [ax = 0, ay = 0] = a;
      const [bx = 0, by = 0] = b;
      if (ay > lat !== by > lat && lng < ((bx - ax) * (lat - ay)) / (by - ay) + ax) inside = !inside;
    }
  }
  return inside;
}

export function isInsideArea(lng: number, lat: number, area: Polygon | MultiPolygon): boolean {
  if (area.type === "Polygon") return insideRings(lng, lat, area.coordinates);
  return area.coordinates.some((polygon) => insideRings(lng, lat, polygon));
}

interface IndexedPolygon {
  country: CountryFeature;
  rings: Position[][];
  west: number;
  south: number;
  east: number;
  north: number;
}

export type CountryLookup = (lng: number, lat: number) => CountryFeature | null;

/**
 * Point-in-country lookup on the source geometry. It needs no rendered tiles,
 * so it gives the same answer on the globe, on the flat map and mid-zoom.
 */
export function createCountryLookup(countries: CountryCollection): CountryLookup {
  const index: IndexedPolygon[] = [];
  for (const country of countries.features) {
    const { geometry } = country;
    const polygons = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
    for (const rings of polygons) {
      const entry: IndexedPolygon = {
        country,
        rings,
        west: Infinity,
        south: Infinity,
        east: -Infinity,
        north: -Infinity,
      };
      for (const [x = 0, y = 0] of rings[0] ?? []) {
        entry.west = Math.min(entry.west, x);
        entry.east = Math.max(entry.east, x);
        entry.south = Math.min(entry.south, y);
        entry.north = Math.max(entry.north, y);
      }
      index.push(entry);
    }
  }
  // Smallest first, so an enclave wins over the country drawn around it.
  const size = (p: IndexedPolygon) => (p.east - p.west) * (p.north - p.south);
  index.sort((a, b) => size(a) - size(b));

  return (lng, lat) => {
    for (const p of index) {
      if (lng < p.west || lng > p.east || lat < p.south || lat > p.north) continue;
      if (insideRings(lng, lat, p.rings)) return p.country;
    }
    return null;
  };
}
