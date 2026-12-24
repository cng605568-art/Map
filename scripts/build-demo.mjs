/**
 * Builds public/scenarios/europe-1939.json, the project a first visit opens with.
 *
 *   node scripts/build-demo.mjs        (Node 22.18+, after build-countries.mjs)
 *
 * Borders of 1939 and the fronts are drawn by hand as waypoints, turned into
 * natural-looking lines by a seeded generator and used to cut the present-day
 * country shapes. Both sides of a cut come from one operation, so factions can
 * never overlap. Troop and casualty figures are illustrative, not sourced data.
 */
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import * as turf from "@turf/turf";
import { feature } from "topojson-client";
import {
  countryFlag,
  DEFAULT_FACTIONS,
  DEFAULT_SETTINGS,
  MARKER_ROTATION_LIMIT,
} from "../lib/constants.ts";
import { PROJECT_FORMAT, PROJECT_VERSION } from "../types/war.ts";

const at = (path) => fileURLToPath(new URL(path, import.meta.url));
const COUNTRIES = at("../public/data/countries-50m.json");
const OUTPUT = at("../public/scenarios/europe-1939.json");
/** 4 decimals: 11 m. */
const PRECISION = 1e4;

/* ------------------------------------------------------------------ */
/* Lines                                                               */
/* ------------------------------------------------------------------ */

const RAD = Math.PI / 180;
const EARTH_KM = 6371;

/** Web Mercator in km at the equator: angles here are the angles seen on screen. */
const project = ([lng, lat]) => [
  EARTH_KM * lng * RAD,
  EARTH_KM * Math.log(Math.tan(Math.PI / 4 + (lat * RAD) / 2)),
];
const unproject = ([x, y]) => [
  x / EARTH_KM / RAD,
  (2 * Math.atan(Math.exp(y / EARTH_KM)) - Math.PI / 2) / RAD,
];

function seededRandom(text) {
  let state = 2166136261;
  for (const char of text) state = Math.imul(state ^ char.charCodeAt(0), 16777619);
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Smooth noise along a line: one random value per wavelength, eased in between. */
function octave(random, wavelength, amplitude) {
  const values = Array.from({ length: 4096 }, () => random() * 2 - 1);
  return (s) => {
    const x = s / wavelength;
    const i = Math.floor(x);
    const t = x - i;
    const ease = t * t * (3 - 2 * t);
    return amplitude * (values[i] + (values[i + 1] - values[i]) * ease);
  };
}

/** [wavelength km, amplitude km]: long ones make salients, short ones a ragged edge. */
const ROUGHNESS = {
  front: [[150, 11], [62, 10], [27, 6], [12, 2.6]],
  pocket: [[44, 3.6], [18, 2.6], [8, 1.2]],
  border: [[34, 2.2], [13, 1.6], [6, 0.8]],
};
const STEP_KM = { front: 4, pocket: 2.7, border: 2.5 };
/** Noise fades out towards both ends, so lines of different kinds can be joined. */
const FADE_KM = 45;

/** A centripetal Catmull-Rom curve never loops or overshoots between waypoints. */
function curve(points, stepsFor) {
  const result = [];
  const last = points.length - 1;
  const reflect = (a, b) => [2 * a[0] - b[0], 2 * a[1] - b[1]];
  for (let i = 0; i < last; i += 1) {
    const p1 = points[i];
    const p2 = points[i + 1];
    const p0 = i > 0 ? points[i - 1] : reflect(p1, p2);
    const p3 = i + 2 <= last ? points[i + 2] : reflect(p2, p1);
    const t0 = 0;
    const t1 = t0 + Math.sqrt(Math.hypot(p1[0] - p0[0], p1[1] - p0[1]));
    const t2 = t1 + Math.sqrt(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]));
    const t3 = t2 + Math.sqrt(Math.hypot(p3[0] - p2[0], p3[1] - p2[1]));
    const mix = (a, b, ta, tb, t) => [0, 1].map((k) => (a[k] * (tb - t) + b[k] * (t - ta)) / (tb - ta));
    const steps = stepsFor(p1, p2);
    for (let n = 0; n < steps; n += 1) {
      const t = t1 + ((t2 - t1) * n) / steps;
      const a1 = mix(p0, p1, t0, t1, t);
      const a2 = mix(p1, p2, t1, t2, t);
      const a3 = mix(p2, p3, t2, t3, t);
      result.push(mix(mix(a1, a2, t0, t2, t), mix(a2, a3, t1, t3, t), t1, t2, t));
    }
  }
  result.push(points[last]);
  return result;
}

/**
 * Turns waypoints into an irregular line. The name seeds the noise, so a line
 * looks the same on every build and does not change when others are edited.
 */
function trace(name, kind, waypoints) {
  const random = seededRandom(name);
  const octaves = ROUGHNESS[kind].map(([length, height]) => octave(random, length, height));
  const groundScale = ([, y]) => Math.cos(unproject([0, y])[1] * RAD);
  const spine = curve(waypoints.map(project), (a, b) => {
    const km = Math.hypot(b[0] - a[0], b[1] - a[1]) * groundScale(a);
    return Math.max(1, Math.round(km / STEP_KM[kind]));
  });
  const travelled = [0];
  for (let i = 1; i < spine.length; i += 1) {
    const [a, b] = [spine[i - 1], spine[i]];
    travelled.push(travelled[i - 1] + Math.hypot(b[0] - a[0], b[1] - a[1]) * groundScale(a));
  }
  const total = travelled[spine.length - 1];
  const line = spine.map((point, i) => {
    const before = spine[Math.max(0, i - 1)];
    const after = spine[Math.min(spine.length - 1, i + 1)];
    const [dx, dy] = [after[0] - before[0], after[1] - before[1]];
    const length = Math.hypot(dx, dy) || 1;
    const s = travelled[i];
    const fade = Math.min(1, s / FADE_KM, (total - s) / FADE_KM);
    const noise = octaves.reduce((sum, wave) => sum + wave(s), 0);
    const offset = (noise * fade) / groundScale(point);
    return unproject([point[0] - (dy / length) * offset, point[1] + (dx / length) * offset]);
  });
  // Drops points that move the line by less than half a pixel at zoom 7.
  return turf.simplify(turf.lineString(line), { tolerance: 0.003, highQuality: true }).geometry.coordinates;
}

/** The area between a line and far-away corners: one side of a front. */
function side(line, corners) {
  return turf.polygon([[...line, ...corners, line[0]]]);
}

function box(west, south, east, north) {
  return turf.bboxPolygon([west, south, east, north]);
}

/* ------------------------------------------------------------------ */
/* Areas                                                               */
/* ------------------------------------------------------------------ */

const topology = JSON.parse(fs.readFileSync(COUNTRIES, "utf8"));
const country = new Map(
  feature(topology, topology.objects.countries).features.map((f) => [f.properties.id, f]),
);

function polygonsOf(area) {
  if (!area) return [];
  const { type, coordinates } = area.geometry;
  return type === "Polygon" ? [coordinates] : coordinates;
}

function fromPolygons(polygons) {
  return polygons.length > 0 ? turf.multiPolygon(polygons) : null;
}

const km2 = (area) => turf.area(area) / 1e6;

/** Areas or country ids, merged. */
function merge(...parts) {
  const areas = parts
    .flat()
    .map((part) => (typeof part === "string" ? country.get(part) : part))
    .filter(Boolean);
  if (areas.length === 0) return null;
  return areas.length === 1 ? areas[0] : turf.union(turf.featureCollection(areas));
}

const CRUMB_KM2 = 90;

/**
 * Cuts an area in two along a mask. Crumbs, left where a hand-drawn line grazes
 * an existing border, join the other side instead of littering the map.
 */
function split(area, mask) {
  const source = typeof area === "string" ? country.get(area) : area;
  const pair = turf.featureCollection([source, mask]);
  const known = new Set(polygonsOf(source).flat(2).map(String));
  const isCrumb = (polygon) =>
    km2(turf.polygon(polygon)) < CRUMB_KM2 && polygon.flat().some((p) => !known.has(String(p)));

  const inside = polygonsOf(turf.intersect(pair));
  const outside = polygonsOf(turf.difference(pair));
  const keepIn = inside.filter((p) => !isCrumb(p));
  const keepOut = outside.filter((p) => !isCrumb(p));
  const moved = [inside.filter(isCrumb), outside.filter(isCrumb)];
  const rejoin = (kept, crumbs) =>
    crumbs.length > 0 ? merge(fromPolygons(kept), ...crumbs.map((c) => turf.polygon(c))) : fromPolygons(kept);
  return { inside: rejoin(keepIn, moved[1]), outside: rejoin(keepOut, moved[0]) };
}

/* ------------------------------------------------------------------ */
/* Borders of 1939                                                     */
/* ------------------------------------------------------------------ */

/** Germany and Poland, Baltic coast to the Czech border. */
const germanPolish = trace("german-polish", "border", [
  [18.12, 55.05], [18.05, 54.82], [18.02, 54.74], [17.92, 54.66], [17.93, 54.55], [17.86, 54.42],
  [17.72, 54.3], [17.66, 54.15], [17.55, 54.0], [17.44, 53.88], [17.46, 53.72], [17.42, 53.6],
  [17.38, 53.48], [17.28, 53.34], [17.12, 53.23], [16.95, 53.13], [16.78, 53.07], [16.56, 52.94],
  [16.36, 52.91], [16.17, 52.89], [15.98, 52.83], [15.82, 52.67], [15.77, 52.54], [15.83, 52.42],
  [15.82, 52.3], [15.88, 52.17], [15.98, 52.05], [16.12, 51.95], [16.3, 51.89], [16.46, 51.82],
  [16.56, 51.73], [16.7, 51.62], [16.92, 51.56], [17.14, 51.6], [17.38, 51.59], [17.55, 51.52],
  [17.68, 51.41], [17.83, 51.31], [17.88, 51.2], [18.06, 51.18], [18.24, 51.18], [18.39, 51.09],
  [18.45, 50.98], [18.58, 50.89], [18.56, 50.76], [18.52, 50.66], [18.62, 50.56], [18.76, 50.49],
  [18.9, 50.42], [18.93, 50.33], [18.8, 50.26], [18.62, 50.22], [18.46, 50.18], [18.35, 50.09],
  [18.33, 49.98], [18.36, 49.8],
]);

/** Danzig, then up the Vistula and around East Prussia to Lithuania. */
const eastPrussian = trace("east-prussian", "border", [
  [18.7, 54.62], [18.57, 54.46], [18.43, 54.4], [18.42, 54.3], [18.5, 54.2], [18.66, 54.12],
  [18.82, 54.08], [18.86, 53.96], [18.8, 53.84], [18.82, 53.72], [18.86, 53.61], [19.06, 53.58],
  [19.3, 53.54], [19.55, 53.55], [19.8, 53.5], [19.93, 53.4], [20.05, 53.31], [20.28, 53.25],
  [20.55, 53.22], [20.82, 53.27], [21.08, 53.4], [21.35, 53.48], [21.65, 53.52], [21.95, 53.53],
  [22.2, 53.61], [22.42, 53.69], [22.58, 53.8], [22.66, 53.96], [22.72, 54.12], [22.74, 54.26],
  [22.8, 54.45],
]);

/** Memel Territory, German again from March 1939. */
const memel = side(
  trace("memel", "border", [
    [20.8, 55.92], [21.06, 55.89], [21.26, 55.84], [21.38, 55.72], [21.47, 55.6], [21.58, 55.46],
    [21.72, 55.34], [21.95, 55.25], [22.2, 55.18], [22.45, 55.1], [22.65, 55.0],
  ]),
  [[21.5, 54.8], [20.4, 55.1]],
);

/** Poland and the Soviet Union, Latvia to the Dniester. */
const polishSoviet = trace("polish-soviet", "border", [
  [28.1, 56.1], [28.18, 55.86], [28.27, 55.68], [28.3, 55.54], [28.18, 55.38], [28.08, 55.2],
  [28.03, 55.03], [28.02, 54.88], [27.86, 54.72], [27.7, 54.55], [27.54, 54.39], [27.4, 54.22],
  [27.24, 54.07], [27.1, 53.92], [26.98, 53.8], [26.96, 53.66], [26.86, 53.5], [26.88, 53.3],
  [26.9, 53.12], [26.95, 52.95], [27.1, 52.8], [27.24, 52.62], [27.4, 52.45], [27.6, 52.32],
  [27.64, 52.15], [27.62, 52.0], [27.72, 51.85], [27.7, 51.62], [27.5, 51.45], [27.42, 51.28],
  [27.38, 51.1], [27.3, 50.94], [27.24, 50.78], [27.28, 50.62], [27.08, 50.47], [26.86, 50.4],
  [26.68, 50.36], [26.6, 50.22], [26.44, 50.1], [26.34, 49.96], [26.24, 49.82], [26.18, 49.66],
  [26.2, 49.48], [26.22, 49.22], [26.27, 48.94], [26.34, 48.7], [26.42, 48.45],
]);

/** Vilnius was Polish until October 1939. */
const vilnius = side(
  trace("vilnius", "border", [
    [23.6, 53.8], [23.78, 54.02], [23.96, 54.1], [24.22, 54.18], [24.46, 54.3], [24.62, 54.45],
    [24.74, 54.6], [24.88, 54.73], [24.98, 54.88], [25.12, 54.98], [25.36, 55.08], [25.62, 55.17],
    [25.82, 55.3], [26.02, 55.42], [26.18, 55.55], [26.4, 55.66], [26.7, 55.78],
  ]),
  [[27.5, 55.6], [27.5, 53.6]],
);

/** Carpathian crest: Poland to the north, Hungarian Transcarpathia to the south. */
const transcarpathia = side(
  trace("carpathians", "border", [
    [22.3, 49.2], [22.56, 49.09], [22.88, 49.0], [23.12, 48.83], [23.38, 48.72], [23.7, 48.6],
    [23.98, 48.46], [24.2, 48.32], [24.5, 48.16], [24.7, 47.95], [24.92, 47.72], [25.1, 47.6],
  ]),
  [[24.5, 47.3], [21.8, 47.9], [21.6, 48.8]],
);

/** Southern Slovakia went to Hungary in November 1938. */
const southSlovakia = side(
  trace("vienna-award", "border", [
    [17.0, 47.86], [17.3, 48.02], [17.6, 48.17], [17.95, 48.16], [18.25, 48.24], [18.6, 48.25],
    [18.95, 48.25], [19.3, 48.28], [19.6, 48.4], [19.95, 48.42], [20.3, 48.58], [20.7, 48.7],
    [21.05, 48.8], [21.35, 48.8], [21.6, 48.62], [21.95, 48.6], [22.4, 48.7],
  ]),
  [[22.6, 48.0], [20.0, 47.6], [17.0, 47.5]],
);

/** Romania's 1939 frontier: Bukovina, then down the Dniester to the Black Sea. */
const greaterRomania = side(
  trace("dniester", "border", [
    [24.85, 47.6], [24.94, 47.76], [25.08, 47.98], [25.2, 48.24], [25.42, 48.36], [25.62, 48.44],
    [25.76, 48.58], [26.0, 48.6], [26.42, 48.52], [26.68, 48.54], [27.0, 48.58], [27.3, 48.58],
    [27.58, 48.48], [27.82, 48.43], [28.08, 48.32], [28.32, 48.16], [28.52, 48.1], [28.74, 47.98],
    [28.96, 47.82], [29.06, 47.64], [29.18, 47.46], [29.16, 47.28], [29.26, 47.08], [29.46, 46.92],
    [29.56, 46.76], [29.74, 46.62], [29.94, 46.5], [30.16, 46.4], [30.32, 46.26], [30.46, 46.1],
    [30.7, 45.9],
  ]),
  [[30.6, 44.8], [26.0, 44.5], [24.5, 46.5]],
);

/** Finnish land that is Russian today. */
const finnishKarelia = side(
  trace("karelia", "border", [
    [29.7, 60.05], [29.98, 60.2], [30.28, 60.3], [30.5, 60.46], [30.72, 60.68], [31.3, 60.95],
    [32.0, 61.2], [32.4, 61.35], [32.6, 61.6], [32.56, 61.88], [32.95, 62.1], [33.0, 62.32],
    [32.55, 62.58], [32.0, 62.76], [31.4, 63.05],
  ]),
  [[27.0, 63.0], [26.5, 60.1]],
);
const finnishSalla = side(
  trace("salla", "border", [
    [29.4, 65.9], [29.95, 66.12], [30.4, 66.42], [30.72, 66.75], [30.7, 67.05], [30.35, 67.4],
    [29.8, 67.8],
  ]),
  [[28.4, 67.8], [28.4, 65.9]],
);
const petsamo = side(
  trace("petsamo", "border", [
    [28.1, 68.35], [28.6, 68.5], [29.4, 68.72], [30.2, 68.98], [31.0, 69.18], [31.6, 69.38],
    [31.95, 69.6], [32.1, 69.85], [32.2, 70.3],
  ]),
  [[28.5, 70.3], [28.0, 69.2]],
);

/** Italy's eastern border from 1920 to 1941, with Istria and Fiume. */
const istria = side(
  trace("rapallo", "border", [
    [13.65, 46.62], [13.84, 46.38], [13.98, 46.22], [14.12, 46.05], [14.24, 45.88], [14.4, 45.68],
    [14.48, 45.48], [14.47, 45.3], [14.5, 45.0], [14.75, 44.4],
  ]),
  [[13.0, 44.4], [12.8, 46.6]],
);

/** Southern Sakhalin and the Kurils were Japanese. */
const japaneseIslands = turf.polygon([[
  [141.5, 43], [157, 43], [157, 50.8], [155.9, 50.88], [146, 49.5], [146, 50], [141.5, 50], [141.5, 43],
]]);

/** The Spanish zone along Morocco's north coast. */
const spanishMorocco = side(
  trace("spanish-morocco", "border", [
    [-7.0, 34.95], [-6.2, 34.98], [-5.5, 34.95], [-4.8, 34.85], [-4.0, 34.8], [-3.3, 34.95],
    [-2.8, 34.98], [-2.4, 35.05], [-2.1, 35.3],
  ]),
  [[-2.5, 36.3], [-7.0, 36.3]],
);

/* ------------------------------------------------------------------ */
/* Pieces of 1939 Europe                                               */
/* ------------------------------------------------------------------ */

/** Siberia, Central Asia and the high Arctic: far outside every shot of this scenario. */
const isRemote = ([lng, lat]) => lng > 62 || (lng > 44 && lat > 67);

/** Thins remote coasts and drops remote islets, which would be half of the file. */
function thinRemote(area) {
  const tolerance = 0.05;
  const isletKm2 = 600;
  const thinRun = (run) =>
    run.length < 3
      ? run
      : turf.simplify(turf.lineString(run), { tolerance, highQuality: true }).geometry.coordinates;
  const thinRing = (ring) => {
    const open = ring.slice(0, -1);
    const start = open.findIndex((point) => !isRemote(point));
    if (start === -1) {
      // Entirely remote: two anchors far apart keep it from collapsing.
      const half = Math.floor(open.length / 2);
      return [...thinRun(open.slice(0, half + 1)), ...thinRun([...open.slice(half), open[0]]).slice(1)];
    }
    const result = [];
    let run = [];
    for (const point of [...open.slice(start), ...open.slice(0, start), open[start]]) {
      if (isRemote(point)) {
        run.push(point);
        continue;
      }
      result.push(...thinRun(run), point);
      run = [];
    }
    return result;
  };
  const isRemoteIslet = (polygon) =>
    polygon[0].every(isRemote) && km2(turf.polygon(polygon)) < isletKm2;
  return fromPolygons(
    polygonsOf(area)
      .filter((polygon) => !isRemoteIslet(polygon))
      .map((polygon) => polygon.map(thinRing)),
  );
}

const kaliningrad = split("RUS", box(19.3, 54.2, 23.1, 55.4));
const germanEast = split("POL", side(germanPolish, [[13.5, 49.0], [13.5, 55.05]]));
const eastPrussia = split(germanEast.outside, side(eastPrussian, [[22.8, 55.2], [18.7, 55.2]]));
const lithuania = split("LTU", memel);
const vilniusSplit = split(lithuania.outside, vilnius);
const polishEast = [[26.4, 47.2], [21.5, 47.2], [21.5, 56.1]];
const belarus = split("BLR", side(polishSoviet, polishEast));
const slovakia = split("SVK", southSlovakia);
const ukraineNorth = split("UKR", transcarpathia);
const bukovina = split(ukraineNorth.outside, greaterRomania);
const galicia = split(bukovina.outside, side(polishSoviet, polishEast));
const moldova = split("MDA", greaterRomania);

let russia = split(kaliningrad.outside, japaneseIslands).outside;
const takeFromRussia = (mask) => {
  const { inside, outside } = split(russia, mask);
  russia = outside;
  return inside;
};
const KARELIA = takeFromRussia(finnishKarelia);
const SALLA = takeFromRussia(finnishSalla);
const PETSAMO = takeFromRussia(petsamo);

/** The part of 1939 Poland that is Polish today. */
const polandCore = eastPrussia.outside;
const POLAND = merge(polandCore, belarus.inside, galicia.inside, vilniusSplit.inside);
const REICH = merge(
  "DEU", "AUT", "CZE", germanEast.inside, eastPrussia.inside, kaliningrad.inside, lithuania.inside,
  slovakia.outside,
);
const USSR = thinRemote(
  merge(
    russia, belarus.outside, galicia.outside, moldova.outside,
    "CRM", "GEO", "ARM", "AZE", "KAZ", "UZB", "TKM", "KGZ", "TJK",
  ),
);
const HUNGARY = merge("HUN", slovakia.inside, ukraineNorth.inside);
const FRENCH_AFRICA = merge(split("MAR", spanishMorocco).outside, "DZA", "TUN");
const LEVANT = merge("SYR", "LBN");
const BRITISH = merge("GBR", "IMN");
const CHANNEL_ISLANDS = merge("JEY", "GGY");
const BRITISH_EAST = merge("EGY", "ISR", "PSX", "JOR", "CYP", "CYN", "MLT");

/* ------------------------------------------------------------------ */
/* Fronts                                                              */
/* ------------------------------------------------------------------ */

const FRONTS = {
  /* Poland, first evening */
  silesia: trace("poland-west", "front", [
    [18.42, 55.0], [18.3, 54.74], [18.12, 54.5], [18.0, 54.28], [18.02, 54.05], [18.18, 53.86],
    [18.34, 53.68], [18.22, 53.5], [17.82, 53.4], [17.5, 53.24], [17.18, 53.04], [16.86, 52.9],
    [16.45, 52.76], [16.18, 52.58], [16.1, 52.36], [16.2, 52.12], [16.42, 51.98], [16.78, 51.82],
    [17.2, 51.72], [17.7, 51.64], [18.15, 51.52], [18.55, 51.4], [18.86, 51.2], [18.98, 50.96],
    [18.96, 50.74], [19.1, 50.54], [19.06, 50.3], [18.94, 50.06], [19.12, 49.86], [19.5, 49.72],
    [19.95, 49.64], [20.45, 49.58], [21.0, 49.54], [21.5, 49.46], [21.9, 49.3], [22.2, 49.0],
  ]),
  prussia: trace("poland-north", "front", [
    [18.4, 53.95], [18.62, 53.72], [18.78, 53.54], [19.1, 53.4], [19.5, 53.34], [19.9, 53.2],
    [20.3, 53.08], [20.72, 53.08], [21.1, 53.22], [21.5, 53.38], [21.9, 53.42], [22.35, 53.5],
    [22.75, 53.7],
  ]),

  /* 17 September 1939: Brest, the Bug and the approaches to Lwow */
  brest: trace("poland-september-17", "front", [
    [22.5, 54.8], [22.8, 54.3], [23.05, 53.9], [23.2, 53.5], [23.5, 53.15], [23.62, 52.75], [23.86, 52.4],
    [23.8, 52.05], [23.5, 51.7], [23.44, 51.3], [23.7, 50.95], [23.94, 50.6], [23.8, 50.25], [23.9, 49.95],
    [23.72, 49.6], [23.36, 49.3], [23.1, 48.95], [22.9, 48.6],
  ]),

  /* The partition line of 28 September: Pisa, Narew, Bug in the north; San in the south */
  narew: trace("narew", "border", [
    [23.8, 53.95], [23.5, 53.93], [23.1, 53.92], [22.6, 53.88], [22.2, 53.66], [21.94, 53.5],
    [21.88, 53.34], [21.84, 53.22], [21.68, 53.12], [21.62, 53.0], [21.8, 52.88], [22.02, 52.76],
    [22.32, 52.66], [22.52, 52.52], [22.7, 52.41], [22.96, 52.34], [23.2, 52.26], [23.5, 52.1],
  ]),
  san: trace("san", "border", [
    [24.3, 50.42], [23.9, 50.38], [23.6, 50.34], [23.28, 50.27], [22.96, 50.2], [22.66, 50.16],
    [22.7, 50.0], [22.8, 49.84], [22.62, 49.76], [22.36, 49.74], [22.26, 49.6], [22.34, 49.46],
    [22.54, 49.3], [22.72, 49.14], [22.88, 48.96],
  ]),

  /* Winter War, 11 February 1940 */
  winterWar: trace("winter-war", "pocket", [
    [28.1, 60.2], [28.62, 60.38], [28.92, 60.52], [29.3, 60.54], [29.75, 60.58], [30.2, 60.62],
    [30.6, 60.74], [31.0, 61.0], [31.4, 61.3], [31.7, 61.6], [31.95, 61.86], [31.86, 62.06],
    [31.5, 62.24], [31.62, 62.44], [32.0, 62.6], [32.3, 62.8],
  ]),

  /* Norway */
  namsos: trace("norway-may-9", "pocket", [
    [10.0, 64.95], [11.6, 65.0], [12.6, 65.08], [13.4, 65.2], [14.8, 65.3], [16.0, 65.4],
  ]),
  salten: trace("norway-may-28", "pocket", [
    [11.0, 66.9], [13.4, 66.96], [14.6, 67.02], [15.6, 67.06], [17.2, 67.12],
  ]),

  /* France */
  somme: trace("somme-aisne", "front", [
    [0.8, 50.2], [1.5, 50.16], [1.8, 50.04], [2.12, 49.94], [2.4, 49.88], [2.74, 49.86], [2.98, 49.76],
    [3.22, 49.58], [3.5, 49.44], [3.86, 49.4], [4.2, 49.44], [4.55, 49.48], [4.86, 49.5], [5.14, 49.5],
    [5.45, 49.48], [5.78, 49.46], [6.1, 49.5],
  ]),
  dunkirk: trace("dunkirk", "pocket", [
    [2.72, 51.3], [2.78, 51.12], [2.92, 51.0], [3.04, 50.84], [3.2, 50.7], [3.16, 50.55],
    [2.96, 50.48], [2.74, 50.56], [2.56, 50.7], [2.4, 50.82], [2.24, 50.92], [2.1, 51.0], [2.0, 51.12],
  ]),
  vichy: trace("demarcation", "pocket", [
    [6.4, 46.7], [6.16, 46.42], [6.0, 46.2], [5.84, 46.3], [5.72, 46.62], [5.54, 46.95], [5.2, 46.92], [4.88, 46.76],
    [4.5, 46.6], [4.08, 46.46], [3.7, 46.52], [3.34, 46.56], [2.95, 46.74], [2.55, 46.92], [2.1, 47.18],
    [1.6, 47.25], [1.12, 47.22], [0.82, 47.04], [0.72, 46.74], [0.62, 46.44], [0.56, 46.12],
    [0.42, 45.8], [0.3, 45.46], [0.16, 45.14], [-0.02, 44.84], [-0.24, 44.54], [-0.36, 44.22],
    [-0.46, 43.94], [-0.62, 43.66], [-0.84, 43.42], [-1.08, 43.24], [-1.26, 43.06], [-1.4, 42.8],
  ]),

  /* Libya, 5 April 1941: Rommel's first advance has just taken Benghazi */
  benghazi: trace("libya-april-5", "pocket", [
    [20.6, 33.4], [20.75, 32.7], [20.9, 32.1], [20.8, 31.5], [20.5, 31.0], [20.56, 30.4], [20.9, 29.8], [21.6, 29.3],
    [22.6, 28.95], [23.7, 28.75], [24.9, 28.4], [26.2, 28.3],
  ]),

  /* Greece, 27 April 1941 */
  corinth: trace("greece", "pocket", [
    [20.6, 37.95], [21.3, 37.78], [21.9, 37.7], [22.5, 37.62], [23.1, 37.5], [23.7, 37.44],
    [24.2, 37.8], [24.6, 38.4], [25.1, 38.95], [25.7, 39.55], [26.6, 39.7], [27.6, 39.5],
  ]),
  gazala: trace("cyrenaica", "pocket", [
    [23.5, 32.7], [23.5, 32.2], [23.62, 31.7], [23.85, 31.1], [24.2, 30.4], [24.7, 29.6], [25.3, 29.0],
  ]),

  /* 16 July 1941 */
  smolensk: trace("east-july-16", "front", [
    [20.4, 57.8], [21.6, 57.82], [22.6, 57.86], [23.6, 58.08], [24.4, 58.4], [25.2, 58.56],
    [26.0, 58.5], [26.8, 58.44], [27.4, 58.6], [27.9, 58.96], [28.6, 59.24], [29.1, 59.02],
    [29.1, 58.6], [29.7, 58.36], [30.3, 58.16], [30.3, 57.8], [29.9, 57.36], [29.75, 56.9],
    [29.95, 56.46], [30.5, 56.04], [31.2, 55.74], [32.0, 55.48], [32.7, 55.26], [33.05, 54.94],
    [32.85, 54.62], [32.3, 54.3], [31.9, 53.95], [31.6, 53.62], [31.0, 53.5], [30.4, 53.4],
    [30.02, 53.06], [29.6, 52.72], [29.1, 52.36], [28.5, 52.0], [28.1, 51.62], [28.3, 51.2],
    [28.8, 50.86], [29.5, 50.62], [30.1, 50.44], [30.16, 50.1], [30.0, 49.76], [29.4, 49.52],
    [28.8, 49.28], [28.2, 48.98], [27.95, 48.6], [28.3, 48.2], [28.7, 47.8], [29.0, 47.4],
    [29.1, 47.0], [28.86, 46.6], [28.5, 46.2], [28.3, 45.8], [28.2, 45.3],
  ]),
  finlandJuly: trace("finland-july-16", "pocket", [
    [32.3, 70.2], [32.1, 69.6], [31.8, 69.3], [31.0, 69.0], [30.1, 68.7], [29.2, 68.3], [29.3, 67.9],
    [30.3, 67.4], [30.9, 67.0], [30.9, 66.6], [30.2, 66.2], [29.4, 65.8], [29.3, 65.0], [29.6, 64.2],
    [30.0, 63.5], [31.0, 62.95], [31.8, 62.72], [32.2, 62.4], [32.15, 62.0], [31.85, 61.64],
    [31.4, 61.4], [31.1, 61.54], [30.9, 61.8], [30.4, 61.86], [29.9, 61.66], [29.2, 61.4], [28.4, 61.2],
  ]),

  /* 16 September 1941: the ring around Kiev has just closed */
  leningrad: trace("leningrad", "pocket", [
    [28.3, 60.0], [28.7, 59.96], [28.98, 59.82], [29.14, 59.68], [29.5, 59.64], [29.8, 59.72],
    [29.93, 59.86], [30.02, 59.95], [30.14, 59.9], [30.24, 59.8], [30.42, 59.72], [30.66, 59.7],
    [30.84, 59.78], [30.96, 59.92], [31.1, 60.06], [31.42, 60.06], [31.62, 59.9], [31.6, 59.74],
  ]),
  kiev: trace("east-september-16", "front", [
    [31.6, 59.74], [31.88, 59.6], [32.04, 59.4], [31.94, 59.14], [31.7, 58.88], [31.4, 58.58], [31.3, 58.26], [31.6, 57.98],
    [32.2, 57.8], [32.7, 57.58], [32.95, 57.24], [32.7, 56.86], [32.3, 56.54], [32.36, 56.16],
    [32.7, 55.74], [32.95, 55.3], [33.05, 54.9], [32.86, 54.5], [33.1, 54.12], [33.6, 53.74],
    [33.86, 53.3], [33.7, 52.84], [33.46, 52.36], [33.36, 51.9], [33.5, 51.4], [33.9, 50.96],
    [34.0, 50.5], [33.86, 50.0], [33.98, 49.5], [34.3, 49.12], [34.8, 48.8], [35.24, 48.5],
    [35.2, 48.1], [35.0, 47.72], [34.66, 47.4], [34.6, 47.0], [34.9, 46.64], [35.0, 46.2],
  ]),
  finlandSeptember: trace("finland-september-16", "pocket", [
    [32.6, 70.2], [32.3, 69.6], [32.0, 69.3], [31.3, 69.0], [30.4, 68.6], [29.9, 68.2], [30.5, 67.7],
    [31.6, 67.2], [32.0, 66.9], [31.8, 66.5], [31.9, 66.0], [31.7, 65.7], [30.9, 65.5], [30.5, 65.1],
    [31.0, 64.7], [31.8, 64.3], [32.1, 63.9], [32.4, 63.4], [33.1, 62.9], [33.8, 62.4], [34.1, 61.9],
    [34.6, 61.5], [35.2, 61.1], [35.0, 60.96], [34.3, 60.9], [33.6, 60.74], [32.9, 60.6], [32.3, 60.8],
    [31.6, 60.9], [30.9, 60.72], [30.5, 60.44], [30.1, 60.22], [29.6, 60.1],
  ]),

  /* 5 December 1941 */
  moscow: trace("east-december-5", "front", [
    [31.6, 59.74], [31.96, 59.66], [32.36, 59.72], [32.8, 59.8], [33.4, 59.74], [33.7, 59.5], [33.4, 59.2],
    [32.7, 58.98], [31.9, 58.74], [31.42, 58.4], [31.7, 58.04], [32.4, 57.86], [32.95, 57.56],
    [33.2, 57.12], [33.8, 56.86], [34.6, 56.84], [35.4, 56.92], [36.0, 56.92], [36.6, 56.74],
    [37.1, 56.5], [37.34, 56.2], [37.12, 55.92], [36.8, 55.66], [36.66, 55.34], [36.84, 55.02],
    [37.14, 54.74], [37.3, 54.4], [37.3, 54.12], [37.7, 53.96], [38.1, 54.2], [38.5, 54.5],
    [38.95, 54.3], [39.0, 53.84], [38.75, 53.34], [38.66, 52.8], [38.3, 52.36], [37.7, 51.9],
    [37.3, 51.4], [37.05, 50.86], [36.96, 50.3], [36.9, 49.8], [37.2, 49.3], [37.8, 48.94],
    [38.3, 48.6], [38.5, 48.2], [38.6, 47.8], [38.8, 47.46], [39.0, 47.1],
  ]),
  finlandDecember: trace("finland-december-5", "pocket", [
    [32.6, 70.2], [32.3, 69.6], [32.0, 69.3], [31.3, 69.0], [30.4, 68.6], [29.9, 68.2], [30.5, 67.7],
    [31.6, 67.2], [32.0, 66.9], [31.8, 66.5], [31.9, 66.0], [31.7, 65.7], [30.9, 65.5], [30.5, 65.1],
    [31.1, 64.6], [32.2, 64.1], [32.9, 63.7], [33.6, 63.3], [34.3, 63.0], [34.8, 62.8], [35.1, 62.4],
    [35.3, 61.9], [35.6, 61.4], [35.5, 61.0], [35.0, 60.94], [34.3, 60.88], [33.6, 60.74], [32.9, 60.6],
    [32.3, 60.8], [31.6, 60.9], [30.9, 60.72], [30.5, 60.44], [30.1, 60.22], [29.6, 60.1],
  ]),
};

/** A closed pocket drawn around a few waypoints. */
function pocket(name, waypoints) {
  return turf.polygon([trace(name, "pocket", [...waypoints, waypoints[0]])]);
}

const WARSAW = pocket("warsaw-pocket", [
  [19.5, 52.34], [19.9, 52.5], [20.5, 52.6], [21.05, 52.6], [21.42, 52.4], [21.4, 52.12], [21.0, 51.98],
  [20.5, 52.04], [20.1, 51.98], [19.66, 52.08],
]);
const NARVIK = pocket("narvik", [
  [16.95, 68.44], [17.4, 68.56], [17.95, 68.54], [18.35, 68.5], [18.5, 68.36], [18.1, 68.2],
  [17.5, 68.24], [17.1, 68.32],
]);
const TOBRUK = pocket("tobruk", [[23.65, 32.3], [23.66, 31.98], [23.9, 31.84], [24.2, 31.9], [24.3, 32.2]]);
const SIDI_BARRANI = side(
  trace("sidi-barrani", "pocket", [[26.1, 31.9], [26.05, 31.45], [25.7, 31.1], [25.2, 30.9], [24.7, 30.7]]),
  [[24.4, 31.2], [24.6, 32.0]],
);
const ODESSA = pocket("odessa", [
  [30.2, 46.2], [30.24, 46.48], [30.46, 46.7], [30.82, 46.8], [31.12, 46.7], [31.2, 46.45], [30.8, 46.2],
]);
const KIEV = pocket("kiev-pocket", [
  [30.4, 50.36], [30.5, 50.68], [30.95, 50.98], [31.5, 51.16], [32.1, 51.02], [32.6, 50.76],
  [32.96, 50.46], [32.98, 50.1], [32.7, 49.8], [32.2, 49.64], [31.66, 49.8], [31.2, 50.02], [30.75, 50.14],
]);
const SEVASTOPOL = pocket("sevastopol", [
  [33.2, 44.8], [33.62, 44.82], [33.84, 44.68], [33.82, 44.46], [33.6, 44.3], [33.2, 44.4],
]);
/** Hiiumaa and Saaremaa held out into October 1941. */
const ESTONIAN_ISLANDS = box(21.6, 57.85, 23.46, 59.2);
const DODECANESE = merge(box(26.75, 36.3, 28.4, 37.3), box(26.2, 36.4, 26.75, 36.7), box(26.9, 35.3, 27.4, 35.9));

/* ------------------------------------------------------------------ */
/* Who holds what, keyframe by keyframe                                */
/* ------------------------------------------------------------------ */

const far = {
  poland: [[13.0, 48.6], [13.0, 55.2]],
  prussia: [[23.4, 54.8], [18.4, 54.8]],
};

/* 1 September 1939 */
const westernThrust = split(POLAND, side(FRONTS.silesia, far.poland));
const northernThrust = split(westernThrust.outside, side(FRONTS.prussia, far.prussia));
const red1 = merge(REICH, westernThrust.inside, northernThrust.inside);
const allied = merge(BRITISH, CHANNEL_ISLANDS, "FRA", FRENCH_AFRICA, LEVANT, BRITISH_EAST);
const blue1 = merge(allied, northernThrust.outside);

/* 17 September 1939: Warsaw surrounded, the Red Army about to cross the border */
const september17 = split(POLAND, side(FRONTS.brest, [[13.0, 48.4], [13.0, 55.4]]));
const warsaw = split(september17.inside, WARSAW);
const redSeptember = merge(REICH, warsaw.outside);
const blueSeptember = merge(allied, september17.outside, warsaw.inside);

/* 10 October 1939: Poland partitioned, Vilnius handed to neutral Lithuania */
const northEast = split(polandCore, side(FRONTS.narew, [[25.0, 52.1], [25.0, 53.9]]));
const southEast = split(northEast.outside, side(FRONTS.san, [[24.8, 49.0], [24.8, 50.4]]));
const red2 = merge(REICH, southEast.outside);
const purple2 = merge(USSR, belarus.inside, galicia.inside, northEast.inside, southEast.inside);

/* 11 February 1940 */
const purple3 = merge(
  purple2,
  split(KARELIA, side(FRONTS.winterWar, [[34.0, 62.8], [34.0, 59.8], [28.0, 59.8]])).inside,
  PETSAMO,
);

/* 8 April 1940: the Moscow peace. 9 May 1940: Denmark and most of Norway */
const purple4 = merge(purple2, KARELIA, SALLA);
const norwayMay9 = split("NOR", side(FRONTS.namsos, [[16.0, 57.0], [3.0, 57.0], [3.0, 64.9]]));
const narvik = split(norwayMay9.outside, NARVIK);
const red4 = merge(red2, "DNK", norwayMay9.inside, narvik.inside);
const blue4 = merge(allied, "FRO", narvik.outside);

/* 28 May 1940 */
const norwayMay28 = split("NOR", side(FRONTS.salten, [[17.4, 57.0], [3.0, 57.0], [3.0, 66.9]]));
const franceMay28 = split("FRA", side(FRONTS.somme, [[6.1, 51.8], [0.8, 51.8]]));
const belgianPocket = split("BEL", side(FRONTS.dunkirk, [[1.8, 51.4]]));
const frenchPocket = split(franceMay28.inside, side(FRONTS.dunkirk, [[1.8, 51.4]]));
const red5 = merge(
  red2, "DNK", "NLD", "LUX", norwayMay28.inside, belgianPocket.outside, frenchPocket.outside,
);
const blue5 = merge(
  BRITISH, CHANNEL_ISLANDS, FRENCH_AFRICA, LEVANT, BRITISH_EAST, "FRO", "ISL",
  norwayMay28.outside, franceMay28.outside, belgianPocket.inside, frenchPocket.inside,
);

/* 25 June 1940: armistice. Vichy France and its colonies are neutral, Italy is in the war */
const occupiedFrance = split("FRA", side(FRONTS.vichy, [[-6.0, 42.8], [-6.0, 52.0], [9.0, 52.0], [9.0, 46.7]])).inside;
const italianIstria = [split("SVN", istria).inside, split("HRV", istria).inside];
const dodecanese = split("GRC", DODECANESE);
const egypt1940 = split("EGY", SIDI_BARRANI);
const italy = merge("ITA", "SMR", "VAT", "ALB", ...italianIstria, dodecanese.inside);
const redJune = merge(red2, "DNK", "NOR", "NLD", "BEL", "LUX", occupiedFrance, italy, "LBY");
const britishWest = merge(BRITISH, "FRO", "ISL");
const blueJune = merge(britishWest, CHANNEL_ISLANDS, BRITISH_EAST);

/* 15 September 1940: the Channel Islands, the Baltic states and Bessarabia have fallen */
const occupiedWest = merge(red2, "DNK", "NOR", "NLD", "BEL", "LUX", occupiedFrance, CHANNEL_ISLANDS);
const red6 = merge(occupiedWest, italy, "LBY", egypt1940.inside);
const blue6 = merge(britishWest, split(BRITISH_EAST, SIDI_BARRANI).outside);
const purple6 = merge(purple4, "EST", "LVA", lithuania.outside, moldova.inside, bukovina.inside);

/* 5 April 1941: Hungary, Romania and Bulgaria have joined; Yugoslavia is next */
const cyrenaica = split("LBY", side(FRONTS.benghazi, [[26.2, 33.4]]));
const redApril = merge(occupiedWest, italy, HUNGARY, "ROU", "BGR", cyrenaica.outside);
const blueApril = merge(britishWest, BRITISH_EAST, dodecanese.outside, cyrenaica.inside);

/* 27 April 1941: Athens falls */
const greece = split(dodecanese.outside, side(FRONTS.corinth, [[27.6, 34.0], [20.6, 34.0]]));
const besiegedLibya = split("LBY", TOBRUK);
const balkans = merge("SVN", "HRV", "BIH", "SRB", "MNE", "KOS", "MKD", "ROU", "BGR", HUNGARY);
const axis1941 = merge(occupiedWest, italy, balkans);
const red7 = merge(axis1941, greece.outside, besiegedLibya.outside);
const blue7 = merge(britishWest, BRITISH_EAST, greece.inside, besiegedLibya.inside);

/* 22 June 1941: Crete has fallen, and three army groups wait on the border */
const redBarbarossa = merge(axis1941, "GRC", besiegedLibya.outside);
const blueBarbarossa = merge(britishWest, BRITISH_EAST, "IRQ", besiegedLibya.inside);

/* 16 July 1941 */
const axisSide = [[27.5, 44.4], [17.0, 44.4]];
const axisAndGreece = merge(axis1941, "GRC", "FIN", "ALD");
const july = split(purple6, side(FRONTS.smolensk, [...axisSide, [17.0, 57.8]]));
const finnishJuly = split(merge(july.outside, PETSAMO), side(FRONTS.finlandJuly, [[27.0, 61.2], [27.0, 70.2]]));
const red8 = merge(axisAndGreece, besiegedLibya.outside, july.inside, finnishJuly.inside);
const blue8 = merge(britishWest, BRITISH_EAST, LEVANT, "IRQ", besiegedLibya.inside);
const purple8 = finnishJuly.outside;

/* 16 September 1941 */
const finnishSide = [[26.0, 60.1], [26.0, 70.2]];
const southToCrimea = [[34.6, 46.1], [34.0, 46.12], [33.5, 46.1], [33.1, 45.9], [32.0, 45.5]];
const soviet1941 = merge(purple6, PETSAMO);
const september = split(
  soviet1941,
  side([...FRONTS.leningrad, ...FRONTS.kiev.slice(1)], [...southToCrimea, ...axisSide, [17.0, 60.0]]),
);
const finnishSeptember = split(september.outside, side(FRONTS.finlandSeptember, finnishSide));
const odessa = split(september.inside, ODESSA);
const kiev = split(odessa.outside, KIEV);
const islands = split(kiev.outside, ESTONIAN_ISLANDS);
const red9 = merge(axisAndGreece, besiegedLibya.outside, islands.outside, finnishSeptember.inside);
const purple9 = merge(finnishSeptember.outside, odessa.inside, kiev.inside, islands.inside);

/* 5 December 1941 */
const kerch = [[38.2, 46.4], [36.9, 45.7], [36.62, 45.35], [36.62, 44.9], [35.5, 43.9]];
const december = split(
  soviet1941,
  side([...FRONTS.leningrad, ...FRONTS.moscow.slice(1)], [...kerch, ...axisSide, [17.0, 60.0]]),
);
const finnishDecember = split(december.outside, side(FRONTS.finlandDecember, finnishSide));
const sevastopol = split(december.inside, SEVASTOPOL);
const crusader = split("LBY", side(FRONTS.gazala, [[26.0, 29.0], [26.0, 32.7]]));
const red10 = merge(axisAndGreece, crusader.outside, sevastopol.outside, finnishDecember.inside);
const blue10 = merge(britishWest, BRITISH_EAST, LEVANT, "IRQ", crusader.inside);
const purple10 = merge(finnishDecember.outside, sevastopol.inside);

/* ------------------------------------------------------------------ */
/* Finished shapes                                                     */
/* ------------------------------------------------------------------ */

const round = (value) => Math.round(value * PRECISION) / PRECISION;

/**
 * Two pieces that meet at a point only one of them has can leave a hairline crack
 * after a union: the outline runs out and straight back. Cuts such needles off.
 */
function withoutNeedles(open) {
  const points = [...open];
  const width = 2 / PRECISION;
  for (let i = 0, checked = 0; points.length > 3 && checked < points.length; ) {
    const n = points.length;
    const [a, b, c] = [points[(i + n - 1) % n], points[i % n], points[(i + 1) % n]];
    const [ux, uy, vx, vy] = [a[0] - b[0], a[1] - b[1], c[0] - b[0], c[1] - b[1]];
    const longest = Math.max(Math.hypot(ux, uy), Math.hypot(vx, vy)) || 1;
    const turnsBack = ux * vx + uy * vy > 0;
    if (turnsBack && Math.abs(ux * vy - uy * vx) / longest < width) {
      points.splice(i % n, 1);
      i = Math.max(0, (i % n) - 1);
      checked = 0;
    } else {
      i = (i + 1) % n;
      checked += 1;
    }
  }
  return points;
}

/** Same start and direction for equal rings, so unchanged islands compare as unchanged. */
function canonical(ring, isOuter) {
  let open = withoutNeedles(ring.slice(0, -1));
  if (turf.booleanClockwise(turf.lineString(ring)) === isOuter) open.reverse();
  let start = 0;
  open.forEach(([lng, lat], i) => {
    const [west, south] = open[start];
    if (lng < west || (lng === west && lat < south)) start = i;
  });
  open = [...open.slice(start), ...open.slice(0, start)];
  return [...open, open[0]];
}

/** Rounds, drops repeated points, needles and pinholes such as San Marino's outline. */
function finish(area) {
  const polygons = [];
  for (const polygon of polygonsOf(area)) {
    const rings = [];
    for (const [index, ring] of polygon.entries()) {
      const points = [];
      for (const [lng, lat] of ring) {
        const next = [round(lng), round(lat)];
        const last = points.at(-1);
        if (!last || last[0] !== next[0] || last[1] !== next[1]) points.push(next);
      }
      if (points.length < 4) continue;
      if (index > 0 && km2(turf.polygon([points])) < 5) continue;
      rings.push(canonical(points, index === 0));
    }
    if (rings.length > 0) polygons.push(rings);
  }
  return { type: "MultiPolygon", coordinates: polygons };
}

const shapes = new Map();
/** The same area object always becomes the same shape, so playback sees it as unchanged. */
function shape(area) {
  if (!shapes.has(area)) shapes.set(area, finish(area));
  return shapes.get(area);
}

/* ------------------------------------------------------------------ */
/* Counters and stamps                                                 */
/* ------------------------------------------------------------------ */

const MAX_TILT = MARKER_ROTATION_LIMIT;
/** px on a stage about 900 px high: enough to keep a counter clear of the front line. */
const DIGIT_WIDTH = 16;
const LINE_GAP = 32;

const halfTurn = (degrees) => ((((degrees + 90) % 180) + 180) % 180) - 90;

/** The front near a point: its direction on screen, and where it runs, in projected km. */
function frontAt(line, near, reachKm = 130) {
  const points = line.map(project);
  const [x, y] = project(near);
  let nearest = 0;
  points.forEach(([px, py], i) => {
    const [bx, by] = points[nearest];
    if (Math.hypot(px - x, py - y) < Math.hypot(bx - x, by - y)) nearest = i;
  });
  const origin = points[nearest];
  const reach = reachKm / Math.cos(near[1] * RAD);
  const walk = (step) => {
    let i = nearest;
    while (points[i + step] && Math.hypot(points[i][0] - origin[0], points[i][1] - origin[1]) < reach) i += step;
    return points[i];
  };
  const [a, b] = [walk(-1), walk(1)];
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  return { origin, along: [(b[0] - a[0]) / length, (b[1] - a[1]) / length] };
}

/**
 * Puts a counter beside a front, parallel to it, on the side its faction holds.
 * `back` moves it further from the line, `at` and `tilt` override the position and
 * the angle altogether. Keep the sign of a counter's angle from one keyframe to the
 * next: on its way from +60 to -60 it would lie flat, straight across the front.
 */
function placeTroop(spec, territories, camera) {
  const { id, factionId, value, front, near, at: fixed, tilt, scale = 1, back = 0 } = spec;
  const { origin, along } = frontAt(front, near ?? fixed);
  // Screen y points down, and the map turns against its bearing.
  const slope = halfTurn(Math.atan2(-along[1], along[0]) / RAD - camera.bearing);
  const rotation = tilt ?? Math.round(Math.max(-MAX_TILT, Math.min(MAX_TILT, slope)));
  let position = fixed;
  if (!position) {
    // A steep front is tilted past the limit: the ends of the number need extra room.
    const halfWidth = (value.toLocaleString("en-US").length * DIGIT_WIDTH * scale) / 2;
    const gap = LINE_GAP + back + halfWidth * Math.sin(Math.abs(slope - rotation) * RAD);
    const kmPerPixel = (2 * Math.PI * EARTH_KM) / (512 * 2 ** camera.zoom);
    const offset = gap * kmPerPixel;
    const candidates = [1, -1].map((s) =>
      unproject([origin[0] - along[1] * offset * s, origin[1] + along[0] * offset * s]),
    );
    const holds = (point, land) => land !== null && turf.booleanPointInPolygon(point, land);
    position = candidates.find((point) =>
      factionId === null
        ? !Object.values(territories).some((land) => holds(point, land))
        : holds(point, territories[factionId]),
    );
    if (!position) throw new Error(`${id} has no land beside the front at ${near}`);
  }
  return { id, factionId, position: position.map(round), value, rotation, scale };
}

const troop = (id, factionId, value, front, near, extra = {}) => ({
  id, factionId, value, front, near, ...extra,
});
const stamp = (id, kind, position, rotation = 0, scale = 1) => ({
  id: `stamp-${id}`, kind, position, rotation, scale,
});

/** Stretches of border that were fronts without moving. */
const MAGINOT = [[5.2, 49.55], [5.8, 49.5], [6.4, 49.45], [7.0, 49.2], [7.6, 49.05], [8.25, 48.95]];
const PARTITION = [
  [23.5, 53.93], [22.3, 53.7], [21.85, 53.2], [22.0, 52.75], [23.2, 52.26], [23.6, 51.6], [24.0, 50.9],
  [23.6, 50.34], [22.7, 50.1], [22.6, 49.5], [22.9, 49.0],
];
const FINLAND_EAST = [[29.8, 67.6], [29.9, 66.2], [29.7, 65.0], [30.2, 64.0], [31.5, 62.9]];
const CHANNEL = [[-5.0, 49.6], [0.0, 50.2], [1.4, 50.9], [2.6, 51.6]];
const ITALY = [[9.0, 45.0], [12.5, 42.2], [17.0, 39.6]];
const AFRICA = [[18.0, 31.6], [25.0, 31.5], [32.0, 31.2]];

/* ------------------------------------------------------------------ */
/* Keyframes                                                           */
/* ------------------------------------------------------------------ */

const LABELS = {
  au: "Australia", be: "Belgium", bg: "Bulgaria", ca: "Canada", de: "Germany", fi: "Finland",
  fr: "France", gb: "United Kingdom", gr: "Greece", hr: "Croatia", hu: "Hungary", it: "Italy",
  nl: "Netherlands", no: "Norway", pl: "Poland", ro: "Romania", rs: "Serbia", ru: "Russia", sk: "Slovakia",
};
const flags = (codes) => codes.split(" ").filter(Boolean).map((code) => countryFlag(code, LABELS[code]));

/**
 * `land`, `losses` and `allies` are listed in faction order: Axis, Allies, Soviet Union.
 * Every campaign opens on its own keyframe, so nothing moves before its date.
 */
const KEYFRAMES = [
  {
    date: "Sep 1, 1939",
    land: [red1, blue1, USSR],
    losses: [2_417, 6_853, 0],
    allies: ["sk", "fr pl", ""],
    camera: { center: [15.6, 51.9], zoom: 4.6, bearing: 0, pitch: 0 },
    transitionMs: 2800,
    troops: [
      troop("army-group-south", "red", 886_104, FRONTS.silesia, [18.7, 51.3]),
      troop("army-group-north", "red", 630_217, FRONTS.silesia, [17.3, 53.15]),
      troop("polish-army", "blue", 949_712, FRONTS.silesia, [19.0, 50.7], { back: 14 }),
      troop("belarusian-front", "purple", 466_516, polishSoviet, [26.9, 53.3]),
    ],
    stamps: [
      stamp("westerplatte", "ship", [19.0, 54.95], 0),
      stamp("warsaw", "explosion", [21.01, 52.23], 0, 1.3),
      stamp("lublin", "aircraft", [23.0, 51.0], 70),
      stamp("bialystok", "aircraft", [22.7, 53.0], 70, 0.8),
    ],
  },
  {
    date: "Sep 17, 1939",
    land: [redSeptember, blueSeptember, USSR],
    losses: [27_940, 142_610, 0],
    allies: ["sk", "fr pl", ""],
    camera: { center: [18.6, 52.0], zoom: 4.8, bearing: 0, pitch: 0 },
    transitionMs: 2600,
    troops: [
      troop("army-group-south", "red", 838_270, FRONTS.brest, [23.8, 50.4]),
      troop("army-group-north", "red", 604_855, FRONTS.brest, [23.4, 53.2]),
      troop("polish-army", "blue", 412_300, FRONTS.brest, [23.6, 51.5]),
      troop("belarusian-front", "purple", 466_516, polishSoviet, [26.9, 53.3]),
    ],
    stamps: [
      stamp("lwow", "clash", [24.0, 49.4], 0, 0.9),
      stamp("warsaw-siege", "siege", [20.55, 52.28], 0),
    ],
  },
  {
    date: "Oct 10, 1939",
    land: [red2, allied, purple2],
    losses: [46_210, 204_386, 3_862],
    allies: ["sk", "fr pl ca au", ""],
    camera: { center: [13.8, 52.2], zoom: 4.6, bearing: 0, pitch: 0 },
    transitionMs: 2600,
    troops: [
      troop("army-group-c", "red", 249_578, MAGINOT, [7.6, 49.05]),
      troop("french-army", "blue", 456_118, MAGINOT, [6.6, 49.4]),
      troop("army-group-north", "red", 197_340, PARTITION, [23.6, 51.7]),
      troop("belarusian-front", "purple", 377_885, PARTITION, [23.6, 51.5]),
    ],
    stamps: [
      stamp("north-sea", "ship", [5.6, 55.2], 0),
      stamp("saar", "artillery", [9.3, 48.2], 0, 0.9),
    ],
  },
  {
    date: "Feb 11, 1940",
    land: [red2, allied, purple3],
    losses: [51_208, 207_941, 238_517],
    allies: ["sk", "fr pl ca au", ""],
    camera: { center: [27.0, 62.5], zoom: 4.85, bearing: 0, pitch: 10 },
    transitionMs: 2200,
    troops: [
      troop("finnish-army", null, 176_430, FRONTS.winterWar, [29.0, 60.5], { back: 22 }),
      troop("leningrad-front", "purple", 614_825, FRONTS.winterWar, [30.6, 60.7], { back: 14 }),
      troop("finnish-north", null, 23_160, FINLAND_EAST, [29.7, 65.0]),
      troop("northern-front", "purple", 143_972, FINLAND_EAST, [29.8, 64.8]),
    ],
    stamps: [
      stamp("summa", "explosion", [28.95, 60.5], 0, 1.1),
      stamp("suomussalmi", "clash", [29.9, 63.5]),
      stamp("kollaa", "artillery", [32.0, 61.9], 0, 0.9),
    ],
  },
  {
    date: "Apr 8, 1940",
    land: [red2, allied, purple4],
    losses: [53_076, 209_174, 345_109],
    allies: ["sk", "fr pl ca au", ""],
    camera: { center: [8.4, 58.3], zoom: 4.3, bearing: 0, pitch: 8 },
    transitionMs: 2800,
    troops: [
      troop("norway-corps", "red", 113_906, FRONTS.namsos, null, { at: [10.2, 53.7] }),
      troop("narvik-force", "blue", 24_613, FRONTS.namsos, null, { at: [-3.9, 56.9] }),
    ],
    stamps: [
      stamp("fleet", "ship", [2.6, 60.4], 0),
      stamp("invasion", "ship", [6.6, 56.3], 0, 0.9),
    ],
  },
  {
    date: "May 9, 1940",
    land: [red4, blue4, purple4],
    losses: [57_384, 214_862, 345_109],
    allies: ["sk", "fr no pl ca au", ""],
    camera: { center: [12.2, 63.7], zoom: 3.85, bearing: 0, pitch: 8 },
    transitionMs: 1800,
    troops: [
      troop("norway-corps", "red", 113_906, FRONTS.namsos, null, { at: [10.4, 61.6] }),
      troop("narvik-force", "blue", 24_613, FRONTS.namsos, null, { at: [12.0, 68.7] }),
    ],
    stamps: [
      stamp("narvik-ship", "ship", [3.6, 65.4], 0),
      stamp("narvik", "explosion", [17.6, 68.42], 0, 0.9),
      stamp("oslo", "aircraft", [9.4, 57.9], 20),
      stamp("namsos", "clash", [12.2, 64.9], 0, 0.9),
    ],
  },
  {
    date: "May 10, 1940",
    land: [red4, blue4, purple4],
    losses: [58_912, 216_730, 345_109],
    allies: ["sk", "fr no nl be pl ca au", ""],
    camera: { center: [4.9, 50.7], zoom: 5.4, bearing: 0, pitch: 12 },
    transitionMs: 2800,
    troops: [
      troop("bef", "blue", 338_226, CHANNEL, null, { at: [2.5, 50.35] }),
      troop("army-group-b", "red", 624_091, FRONTS.somme, null, { at: [8.2, 52.3] }),
      troop("army-group-a", "red", 1_208_455, FRONTS.somme, null, { at: [8.6, 50.5] }),
      troop("french-army", "blue", 943_217, FRONTS.somme, null, { at: [3.6, 48.7] }),
      troop("army-group-c", "red", 321_847, MAGINOT, [7.8, 49.02]),
      troop("maginot", "blue", 398_562, MAGINOT, [6.9, 49.25], { back: 4 }),
    ],
    stamps: [
      stamp("rotterdam", "aircraft", [5.6, 52.0], -70, 0.9),
      stamp("eben-emael", "explosion", [5.7, 50.85], 0, 0.9),
    ],
  },
  {
    date: "May 28, 1940",
    land: [red5, blue5, purple4],
    losses: [118_642, 346_275, 345_109],
    allies: ["sk", "fr no nl be pl ca au", ""],
    camera: { center: [4.2, 50.1], zoom: 5.5, bearing: -4, pitch: 15 },
    transitionMs: 2800,
    troops: [
      troop("bef", "blue", 338_226, CHANNEL, null, { at: [0.0, 51.4] }),
      troop("army-group-b", "red", 624_091, FRONTS.somme, null, { at: [5.3, 51.3] }),
      troop("army-group-a", "red", 1_208_455, FRONTS.somme, null, { at: [5.7, 50.4] }),
      troop("french-army", "blue", 943_217, FRONTS.somme, [3.4, 49.5], { back: 8 }),
      troop("army-group-c", "red", 321_847, MAGINOT, [7.8, 49.02]),
      troop("maginot", "blue", 398_562, MAGINOT, [6.9, 49.25], { back: 4 }),
    ],
    stamps: [
      stamp("sedan", "explosion", [4.94, 49.72], 0, 0.9),
      stamp("breakthrough", "tank", [3.6, 50.0], 0, 0.9),
      stamp("dunkirk", "ship", [2.1, 51.9], 0, 0.9),
      stamp("stukas", "aircraft", [3.3, 51.6], -70, 0.8),
    ],
  },
  {
    date: "Jun 25, 1940",
    land: [redJune, blueJune, purple4],
    losses: [187_405, 561_940, 345_109],
    allies: ["it sk", "no nl be pl ca au", ""],
    camera: { center: [3.6, 48.5], zoom: 4.95, bearing: 0, pitch: 6 },
    transitionMs: 2200,
    troops: [
      troop("bef", "blue", 338_226, CHANNEL, null, { at: [-1.4, 52.3] }),
      troop("army-group-b", "red", 624_091, CHANNEL, null, { at: [-0.4, 48.2] }),
      troop("army-group-a", "red", 1_208_455, CHANNEL, null, { at: [4.6, 48.4] }),
      troop("vichy", null, 94_200, ITALY, null, { at: [2.6, 45.0] }),
      troop("italian-army", "red", 312_408, ITALY, null, { at: [8.9, 45.0] }),
    ],
    stamps: [
      stamp("loire", "tank", [2.0, 47.5], 0, 0.9),
      stamp("alps", "clash", [6.9, 44.7], 0, 0.9),
      stamp("aerial", "ship", [-4.6, 47.0], 0, 0.9),
    ],
  },
  {
    date: "Sep 15, 1940",
    land: [red6, blue6, purple6],
    losses: [214_937, 598_364, 345_109],
    allies: ["it sk", "no nl be pl ca au", ""],
    camera: { center: [1.4, 51.0], zoom: 5.2, bearing: 0, pitch: 12 },
    transitionMs: 2600,
    troops: [
      troop("bef", "blue", 612_845, CHANNEL, null, { at: [-1.7, 52.5] }),
      troop("army-group-a", "red", 318_407, CHANNEL, null, { at: [2.6, 49.2] }),
      troop("army-group-b", "red", 247_960, CHANNEL, null, { at: [6.4, 51.7] }),
    ],
    stamps: [
      stamp("london", "explosion", [-0.12, 51.5], 0, 1.2),
      stamp("channel-1", "aircraft", [1.7, 50.8], -40, 0.9),
      stamp("channel-2", "aircraft", [-1.4, 50.1], -20, 0.9),
      stamp("atlantic", "ship", [-5.8, 49.5]),
    ],
  },
  {
    date: "Apr 5, 1941",
    land: [redApril, blueApril, purple6],
    losses: [338_214, 651_870, 345_109],
    allies: ["it hu ro bg sk", "gr no nl be pl ca au", ""],
    camera: { center: [20.4, 37.2], zoom: 4.45, bearing: 0, pitch: 10 },
    transitionMs: 2600,
    troops: [
      troop("twelfth-army", "red", 287_160, FRONTS.corinth, null, { at: [25.2, 42.9] }),
      troop("yugoslav-army", null, 700_400, FRONTS.corinth, null, { at: [19.6, 43.9] }),
      troop("greek-army", "blue", 430_250, FRONTS.corinth, null, { at: [21.9, 39.3] }),
      troop("africa-corps", "red", 84_216, AFRICA, null, { at: [17.4, 30.6] }),
      troop("desert-force", "blue", 71_592, AFRICA, null, { at: [23.2, 30.9] }),
    ],
    stamps: [
      stamp("taranto", "ship", [18.2, 38.4], 0, 0.9),
      stamp("agedabia", "tank", [20.0, 30.9], 0, 0.9),
    ],
  },
  {
    date: "Apr 27, 1941",
    land: [red7, blue7, purple6],
    losses: [389_126, 712_583, 345_109],
    allies: ["it hu ro bg sk hr", "gr rs no nl be pl ca au", ""],
    camera: { center: [21.4, 37.8], zoom: 4.35, bearing: 0, pitch: 12 },
    transitionMs: 2400,
    troops: [
      troop("twelfth-army", "red", 287_160, FRONTS.corinth, null, { at: [22.4, 41.9] }),
      troop("crete-force", "blue", 42_187, AFRICA, null, { at: [24.8, 35.2] }),
      troop("africa-corps", "red", 84_216, AFRICA, null, { at: [20.6, 30.9] }),
      troop("desert-force", "blue", 71_592, AFRICA, null, { at: [28.0, 30.6] }),
    ],
    stamps: [
      stamp("belgrade", "explosion", [20.46, 44.8]),
      stamp("olympus", "tank", [22.2, 39.7]),
      stamp("matapan", "ship", [21.2, 36.2]),
      stamp("tobruk", "siege", [23.95, 32.1], 0, 0.9),
    ],
  },
  {
    date: "Jun 22, 1941",
    land: [redBarbarossa, blueBarbarossa, purple6],
    losses: [421_354, 738_209, 346_870],
    allies: ["it hu ro bg sk hr", "gr rs no nl be pl ca au", ""],
    camera: { center: [23.6, 53.2], zoom: 4.8, bearing: 0, pitch: 10 },
    transitionMs: 3200,
    troops: [
      troop("army-group-north", "red", 655_340, PARTITION, null, { at: [21.2, 54.3], tilt: 40 }),
      troop("army-group-centre", "red", 1_326_905, PARTITION, null, { at: [21.0, 52.4], tilt: 60 }),
      troop("army-group-south", "red", 998_170, PARTITION, null, { at: [21.7, 49.8], tilt: 60 }),
      troop("leningrad-front", "purple", 379_500, PARTITION, null, { at: [25.4, 56.2], tilt: 40 }),
      troop("minsk-front", "purple", 671_165, PARTITION, null, { at: [25.6, 53.4], tilt: 60 }),
      troop("kiev-front", "purple", 907_046, PARTITION, null, { at: [26.4, 50.4] }),
    ],
    stamps: [
      stamp("brest-1941", "explosion", [23.75, 52.1], 0, 1.1),
      stamp("grodno", "aircraft", [23.6, 53.9], 60, 0.9),
      stamp("kaunas", "tank", [23.2, 55.2], 0, 0.9),
    ],
  },
  {
    date: "Jul 16, 1941",
    land: [red8, blue8, purple8],
    losses: [556_830, 741_096, 1_187_942],
    allies: ["it ro fi hu bg sk hr", "gr rs no nl be pl ca au", ""],
    camera: { center: [28.6, 53.6], zoom: 4.45, bearing: 0, pitch: 12 },
    transitionMs: 3000,
    troops: [
      troop("army-group-north", "red", 641_208, FRONTS.smolensk, [29.9, 57.4]),
      troop("army-group-centre", "red", 1_308_774, FRONTS.smolensk, [31.0, 55.85], { back: 12 }),
      troop("army-group-south", "red", 972_415, FRONTS.smolensk, [27.95, 48.75], { back: 10, tilt: 60 }),
      troop("leningrad-front", "purple", 498_126, FRONTS.smolensk, [30.3, 58.0]),
      troop("western-front", "purple", 1_024_389, FRONTS.smolensk, [32.9, 54.7], { back: 6 }),
      troop("kiev-front", "purple", 907_046, FRONTS.smolensk, [29.9, 49.7]),
    ],
    stamps: [
      stamp("minsk", "aircraft", [27.4, 52.7], 60, 0.9),
      stamp("smolensk", "explosion", [32.3, 54.5], 0, 1.1),
      stamp("zhytomyr", "tank", [29.7, 50.5], 0, 0.9),
    ],
  },
  {
    date: "Sep 16, 1941",
    land: [red9, blue8, purple9],
    losses: [1_043_286, 768_237, 2_512_740],
    allies: ["it ro fi hu bg sk hr", "gr rs no nl be pl ca au", ""],
    camera: { center: [30.8, 54.0], zoom: 4.2, bearing: 0, pitch: 12 },
    transitionMs: 3200,
    troops: [
      troop("army-group-north", "red", 588_340, FRONTS.kiev, [31.5, 58.2]),
      troop("army-group-centre", "red", 1_183_719, FRONTS.kiev, [32.9, 54.5]),
      troop("army-group-south", "red", 861_052, FRONTS.kiev, [34.6, 48.95], { back: 8 }),
      troop("leningrad-front", "purple", 452_307, FRONTS.kiev, [31.9, 58.0]),
      troop("western-front", "purple", 1_250_861, FRONTS.kiev, [32.9, 55.0]),
      troop("kiev-pocket", "purple", 452_720, [[30.4, 50.4], [33.0, 50.3]], null, { at: [31.7, 50.46], scale: 0.75 }),
    ],
    stamps: [
      stamp("leningrad", "siege", [30.3, 59.94]),
      stamp("kiev", "explosion", [29.5, 50.9], 0, 1.1),
      stamp("lokhvytsia", "tank", [33.3, 51.3], 0, 0.9),
    ],
  },
  {
    date: "Dec 5, 1941",
    land: [red10, blue10, purple10],
    losses: [1_648_118, 803_452, 4_386_519],
    allies: ["it ro fi hu bg sk hr", "gr rs no nl be pl ca au", ""],
    camera: { center: [33.4, 53.8], zoom: 4.25, bearing: 0, pitch: 15 },
    transitionMs: 3000,
    troops: [
      troop("army-group-north", "red", 562_914, FRONTS.moscow, [32.0, 57.95]),
      troop("army-group-centre", "red", 1_070_226, FRONTS.moscow, [36.8, 55.1], { back: 14 }),
      troop("army-group-south", "red", 794_581, FRONTS.moscow, [37.0, 50.2]),
      troop("leningrad-front", "purple", 487_630, FRONTS.moscow, [32.6, 57.7]),
      troop("moscow-front", "purple", 1_100_473, FRONTS.moscow, [37.0, 55.7], { back: 26 }),
      troop("southwest-front", "purple", 668_905, FRONTS.moscow, [37.1, 49.8]),
    ],
    stamps: [
      stamp("leningrad", "siege", [30.3, 59.94]),
      stamp("moscow", "explosion", [36.9, 56.1], 0, 1.2),
      stamp("kashira", "tank", [38.0, 54.1]),
      stamp("rostov", "clash", [38.5, 48.2], 0, 0.9),
    ],
  },
];

/* ------------------------------------------------------------------ */
/* Project file                                                        */
/* ------------------------------------------------------------------ */

const FACTION_IDS = DEFAULT_FACTIONS.map((f) => f.id);
const NAMES = ["Axis", "Allies", "Soviet Union"];
const LEAD_FLAGS = ["de", "gb", "ru"];
const factions = DEFAULT_FACTIONS.map((faction, i) => ({
  ...faction,
  name: NAMES[i],
  flag: countryFlag(LEAD_FLAGS[i], LABELS[LEAD_FLAGS[i]]),
}));

const byFaction = (values) => Object.fromEntries(FACTION_IDS.map((id, i) => [id, values[i]]));

const keyframes = KEYFRAMES.map(({ date, land, losses, allies, camera, transitionMs, troops, stamps }) => {
  const territories = byFaction(land.map(shape));
  const scene = {
    date,
    territories,
    casualties: byFaction(losses),
    allies: byFaction(allies.map(flags)),
    troops: troops.map((spec) => placeTroop(spec, territories, camera)),
    stamps,
    pip: null,
  };
  return { id: `kf-${new Date(`${date} UTC`).toISOString().slice(0, 10)}`, scene, camera, transitionMs };
});

/** Fails the build rather than shipping a scenario where two sides own one place. */
function checkOverlaps() {
  for (const { scene } of keyframes) {
    const areas = Object.entries(scene.territories);
    for (const [i, [a, first]] of areas.entries()) {
      for (const [b, second] of areas.slice(i + 1)) {
        const shared = turf.intersect(turf.featureCollection([turf.feature(first), turf.feature(second)]));
        const size = shared ? km2(shared) : 0;
        if (size > 1) throw new Error(`${scene.date}: ${a} and ${b} overlap by ${size.toFixed(1)} km²`);
      }
    }
  }
}
checkOverlaps();

/* ------------------------------------------------------------------ */
/* Framing                                                             */
/* ------------------------------------------------------------------ */

/** Editor stages of a 1600x900 and a 1366x768 window. Cinema mode frames the same land. */
const STAGES = [[1264, 715], [1030, 583]];
/** Vertical field of view of the map's camera: this many stage heights to the ground. */
const CAMERA_DISTANCE = 1.5;
const EDGE_PX = 6;

function rectangle(centerX, centerY, width, height, degrees = 0) {
  const [cos, sin] = [Math.cos(degrees * RAD), Math.sin(degrees * RAD)];
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => {
    const [x, y] = [(i * width) / 2, (j * height) / 2];
    return [centerX + x * cos - y * sin, centerY + x * sin + y * cos];
  });
}

/** Two convex shapes are apart when some side of either one separates them. */
function areApart(a, b) {
  return [a, b].some((shape) =>
    shape.some(([x1, y1], i) => {
      const [x2, y2] = shape[(i + 1) % shape.length];
      const along = (points) => points.map(([x, y]) => x * (y2 - y1) + y * (x1 - x2));
      const [p, q] = [along(a), along(b)];
      return Math.max(...p) < Math.min(...q) || Math.max(...q) < Math.min(...p);
    }),
  );
}

/** Where every counter, stamp and HUD panel lands on a stage. Sizes follow markerMath.ts and hud.css. */
function layOut({ scene, camera }, [width, height]) {
  const scale = (512 * 2 ** camera.zoom) / (2 * Math.PI * EARTH_KM);
  const [centerX, centerY] = project(camera.center);
  const [cosB, sinB] = [Math.cos(camera.bearing * RAD), Math.sin(camera.bearing * RAD)];
  const [cosP, sinP] = [Math.cos(camera.pitch * RAD), Math.sin(camera.pitch * RAD)];
  const distance = CAMERA_DISTANCE * height;
  const toScreen = (position) => {
    const [px, py] = project(position);
    const [east, north] = [(px - centerX) * scale, (py - centerY) * scale];
    const [x, y] = [east * cosB - north * sinB, east * sinB + north * cosB];
    const shrink = distance / (distance + y * sinP);
    return [width / 2 + x * shrink, height / 2 - y * cosP * shrink];
  };
  const steps = camera.zoom - 4.1;
  const zoomed = (Math.min(width, height) / 100) * 2 ** (steps * (steps < 0 ? 0.28 : 0.18));
  const markers = [
    ...scene.troops.map((t) => {
      const text = t.value.toLocaleString("en-US");
      const em = Math.max(15 / (Math.min(width, height) / 100), 3.5) * zoomed * t.scale;
      const length = [...text].reduce((sum, c) => sum + (c === "," ? 0.3 : 0.62), 0.1);
      return { id: t.id, shape: rectangle(...toScreen(t.position), length * em, 0.85 * em, t.rotation) };
    }),
    ...scene.stamps.map((s) => {
      const size = 5.2 * zoomed * s.scale * 0.85;
      return { id: s.id, shape: rectangle(...toScreen(s.position), size, size) };
    }),
  ];
  const u = Math.max(0.5, Math.min(height / 1080, width / 1000));
  const panels = [
    { id: "casualties", shape: rectangle(28 * u + 164 * u, 28 * u + 168 * u, 328 * u, 336 * u) },
    { id: "date", shape: rectangle(width - 28 * u - 150 * u, 28 * u + 29 * u, 300 * u, 58 * u) },
  ];
  return { markers, panels };
}

/** Fails the build when a marker is cut off, hidden behind the HUD or on top of another. */
function checkFraming() {
  const problems = [];
  for (const keyframe of keyframes) {
    for (const stage of STAGES) {
      const { markers, panels } = layOut(keyframe, stage);
      const where = `${keyframe.scene.date} at ${stage.join("x")}`;
      for (const [i, { id, shape }] of markers.entries()) {
        const isInside = shape.every(
          ([x, y]) => Math.min(x, y, stage[0] - x, stage[1] - y) >= EDGE_PX,
        );
        if (!isInside) problems.push(`${where}: ${id} is cut off`);
        for (const other of [...markers.slice(i + 1), ...panels]) {
          if (!areApart(shape, other.shape)) problems.push(`${where}: ${id} touches ${other.id}`);
        }
      }
    }
  }
  if (problems.length > 0) throw new Error(`Framing problems\n  ${problems.join("\n  ")}`);
}
checkFraming();

/*
 * The pooled layout that lib/projectIO.ts writes and reads: every distinct shape,
 * and in it every distinct polygon, once, referred to by index. The islands that all
 * keyframes share would otherwise be almost half of the file.
 */
function pool() {
  const items = [];
  const indices = new Map();
  return {
    items,
    add(key, write) {
      if (!indices.has(key)) indices.set(key, items.push(write()) - 1);
      return indices.get(key);
    },
  };
}
const polygonPool = pool();
const shapePool = pool();
const mapPool = pool();
const poolPolygons = ({ coordinates }) =>
  coordinates.map((polygon) => polygonPool.add(JSON.stringify(polygon), () => polygon));
const scenes = keyframes.map(({ scene }) => {
  const refs = {};
  for (const [id, territory] of Object.entries(scene.territories)) {
    refs[id] = shapePool.add(territory, () => poolPolygons(territory));
  }
  return { ...scene, territories: mapPool.add(JSON.stringify(refs), () => refs) };
});

const json = JSON.stringify({
  format: PROJECT_FORMAT,
  version: PROJECT_VERSION,
  name: "Europe 1939-1941",
  savedAt: "2026-12-24T00:00:00.000Z",
  settings: DEFAULT_SETTINGS,
  camera: keyframes[0].camera,
  factions,
  scene: 0,
  keyframes: keyframes.map((keyframe, i) => ({ ...keyframe, scene: i })),
  pools: {
    scenes,
    territories: mapPool.items,
    shapes: shapePool.items,
    images: [],
    polygons: polygonPool.items,
  },
});
fs.writeFileSync(OUTPUT, json);
const kb = (bytes) => `${(bytes / 1000).toFixed(0)} kB`;
process.stdout.write(
  `${scenes.length} keyframes, ${shapePool.items.length} shapes, ${kb(Buffer.byteLength(json))}, ` +
    `${kb(gzipSync(json, { level: 9 }).length)} gzipped\n`,
);
