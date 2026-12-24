/**
 * Builds public/data/countries-50m.json, the clickable country layer.
 *
 *   node scripts/build-countries.mjs [path-or-url-of-ne_50m_admin_0_countries.geojson]
 *
 * Without an argument it downloads the source from the Natural Earth repository.
 * TopoJSON encoding is done by mapshaper through a one-off `npx`, so the project
 * itself carries no dependency on it. Offline, point MAPSHAPER at an installed copy:
 *
 *   MAPSHAPER=/path/to/node_modules/.bin/mapshaper node scripts/build-countries.mjs ne50.geojson
 *
 * Output: a Topology with one object, "countries", whose geometries carry exactly
 * { id, name, iso2 }. Neighbours share arcs, so borders can never drift apart.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { feature } from "topojson-client";

const SOURCE =
  "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_50m_admin_0_countries.geojson";
const MAPSHAPER_VERSION = "0.8.27";
/** Grid steps across 360°: about 55 m, under a fifth of a pixel at zoom 8. */
const QUANTIZATION = 7.2e5;
const OUTPUT = fileURLToPath(new URL("../public/data/countries-50m.json", import.meta.url));

/** Its Mercator closure is a straight band across the bottom of the map. */
const DROPPED = new Set(["ATA"]);

/** Everyday English names where Natural Earth's NAME is abbreviated, formal or dated. */
const NAMES = {
  ATC: "Ashmore and Cartier Islands",
  ATF: "French Southern Territories",
  ATG: "Antigua and Barbuda",
  BIH: "Bosnia and Herzegovina",
  CAF: "Central African Republic",
  COD: "DR Congo",
  COG: "Republic of the Congo",
  COK: "Cook Islands",
  CPV: "Cape Verde",
  CYM: "Cayman Islands",
  CYN: "Northern Cyprus",
  DOM: "Dominican Republic",
  FLK: "Falkland Islands",
  FRO: "Faroe Islands",
  GNQ: "Equatorial Guinea",
  HMD: "Heard and McDonald Islands",
  IOT: "British Indian Ocean Territory",
  KNA: "Saint Kitts and Nevis",
  MAF: "Saint Martin",
  BLM: "Saint Barthélemy",
  MHL: "Marshall Islands",
  MNP: "Northern Mariana Islands",
  PCN: "Pitcairn Islands",
  PYF: "French Polynesia",
  SAH: "Western Sahara",
  SDS: "South Sudan",
  SGS: "South Georgia and the South Sandwich Islands",
  SLB: "Solomon Islands",
  SPM: "Saint Pierre and Miquelon",
  SWZ: "Eswatini",
  TCA: "Turks and Caicos Islands",
  USA: "United States",
  VAT: "Vatican City",
  VCT: "Saint Vincent and the Grenadines",
  VGB: "British Virgin Islands",
  VIR: "U.S. Virgin Islands",
  WLF: "Wallis and Futuna",
};

/**
 * Detached parts that become features of their own, so that clicking France does
 * not also annex French Guiana. `test` receives a polygon's bounding box centre.
 * Ids are Natural Earth's own subunit codes, except Crimea.
 */
const inBox = (west, south, east, north) => (lng, lat) =>
  lng >= west && lng <= east && lat >= south && lat <= north;
const DETACHED = {
  FRA: [
    { id: "GUF", name: "French Guiana", iso2: "gf", test: inBox(-56, 0, -50, 7) },
    { id: "MTQ", name: "Martinique", iso2: "mq", test: inBox(-61.4, 14, -60.5, 15.2) },
    { id: "GLP", name: "Guadeloupe", iso2: "gp", test: inBox(-62, 15.5, -61, 17) },
    { id: "REU", name: "Réunion", iso2: "re", test: inBox(55, -22, 56, -20) },
    { id: "MYT", name: "Mayotte", iso2: "yt", test: inBox(44.5, -13.5, 45.5, -12) },
  ],
  NOR: [
    { id: "NJM", name: "Jan Mayen", iso2: "sj", test: inBox(-10, 70, -7, 72) },
    { id: "NSV", name: "Svalbard", iso2: "sj", test: inBox(9, 74, 35, 81) },
  ],
  NLD: [{ id: "NLY", name: "Caribbean Netherlands", iso2: "bq", test: inBox(-69, 11, -62, 19) }],
  PRT: [
    { id: "PMD", name: "Madeira", iso2: "pt", test: inBox(-18, 32, -16, 34) },
    { id: "PAZ", name: "Azores", iso2: "pt", test: inBox(-32, 36, -24, 40) },
  ],
  ESP: [{ id: "ESC", name: "Canary Islands", iso2: "es", test: inBox(-19, 27, -13, 30) }],
  USA: [
    { id: "USH", name: "Hawaii", iso2: "us", test: inBox(-161, 18, -154, 23) },
    {
      id: "USK",
      name: "Alaska",
      iso2: "us",
      test: (lng, lat) => (lng < -129 || lng > 170) && lat > 50,
    },
  ],
  NZL: [{ id: "TKL", name: "Tokelau", iso2: "tk", test: inBox(-173, -10, -170, -8) }],
  ECU: [{ id: "ECG", name: "Galápagos Islands", iso2: "ec", test: inBox(-92, -2, -89, 1) }],
  CHL: [{ id: "CHP", name: "Easter Island", iso2: "cl", test: inBox(-110, -28, -109, -26) }],
  IOA: [
    { id: "CXR", name: "Christmas Island", iso2: "cx", test: inBox(105, -11, 106, -10) },
    { id: "CCK", name: "Cocos Islands", iso2: "cc", test: inBox(96, -13, 97, -12) },
  ],
  // Natural Earth files Crimea under Russia. As its own feature it can be given to
  // either side with one click; the flag follows its internationally recognised status.
  RUS: [{ id: "CRM", name: "Crimea", iso2: "ua", test: inBox(32, 44, 37, 47) }],
};

function polygonsOf(geometry) {
  return geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
}

function boxCentre([outer]) {
  let [west, south, east, north] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [lng, lat] of outer) {
    west = Math.min(west, lng);
    east = Math.max(east, lng);
    south = Math.min(south, lat);
    north = Math.max(north, lat);
  }
  return [(west + east) / 2, (south + north) / 2];
}

function makeFeature(properties, polygons) {
  return {
    type: "Feature",
    properties,
    geometry: { type: "MultiPolygon", coordinates: polygons },
  };
}

/** ISO_A2_EH is the column with real codes for France, Norway and Kosovo. */
function iso2Of(source) {
  const code = String(source.ISO_A2_EH ?? "").toLowerCase();
  return /^[a-z]{2}$/.test(code) ? code : null;
}

function buildFeatures(collection) {
  const features = [];
  for (const { properties: source, geometry } of collection.features) {
    const id = source.ADM0_A3;
    if (DROPPED.has(id)) continue;
    const rules = DETACHED[id] ?? [];
    const groups = new Map(rules.map((rule) => [rule, []]));
    const home = [];
    for (const polygon of polygonsOf(geometry)) {
      const rule = rules.find((candidate) => candidate.test(...boxCentre(polygon)));
      (rule ? groups.get(rule) : home).push(polygon);
    }
    if (home.length > 0) {
      features.push(makeFeature({ id, name: NAMES[id] ?? source.NAME, iso2: iso2Of(source) }, home));
    }
    for (const [{ id: partId, name, iso2 }, polygons] of groups) {
      if (polygons.length === 0) throw new Error(`No polygon matched the rule for ${name}`);
      features.push(makeFeature({ id: partId, name, iso2 }, polygons));
    }
  }
  return features.sort((a, b) => (a.properties.id < b.properties.id ? -1 : 1));
}

function runMapshaper(args) {
  const local = process.env.MAPSHAPER;
  if (local) execFileSync(local, args, { stdio: "inherit" });
  else execFileSync("npx", ["--yes", `mapshaper@${MAPSHAPER_VERSION}`, ...args], { stdio: "inherit" });
}

async function readSource(location) {
  if (!/^https?:/.test(location)) return JSON.parse(fs.readFileSync(location, "utf8"));
  const response = await fetch(location);
  if (!response.ok) throw new Error(`Download failed: ${response.status} ${location}`);
  return response.json();
}

/** Spherical signed area (steradians); only its size and sign are used. */
function ringArea(ring) {
  const rad = Math.PI / 180;
  let sum = 0;
  for (let i = 1; i < ring.length; i += 1) {
    const [x0, y0] = ring[i - 1];
    const [x1, y1] = ring[i];
    sum += (x1 - x0) * rad * (2 + Math.sin(y0 * rad) + Math.sin(y1 * rad));
  }
  return sum / 2;
}

function validate(topology) {
  if (Object.keys(topology.objects).join() !== "countries") {
    throw new Error("The topology must hold exactly one object named countries");
  }
  const { features } = feature(topology, topology.objects.countries);
  const ids = new Set();
  for (const { properties, geometry } of features) {
    const label = `${properties.id} (${properties.name})`;
    if (ids.has(properties.id)) throw new Error(`Duplicate id ${label}`);
    ids.add(properties.id);
    if (Object.keys(properties).join() !== "id,name,iso2") throw new Error(`Bad properties: ${label}`);
    if (/\.(\s|$)/.test(properties.name.replace("U.S.", ""))) throw new Error(`Abbreviated: ${label}`);
    for (const polygon of polygonsOf(geometry)) {
      polygon.forEach((ring, index) => {
        const closed = String(ring[0]) === String(ring.at(-1));
        if (!closed || ring.length < 4) throw new Error(`Open or degenerate ring in ${label}`);
        const area = Math.abs(ringArea(ring));
        if (index === 0 && !(area > 0)) throw new Error(`Empty polygon in ${label}`);
      });
    }
  }
  return features.length;
}

const work = fs.mkdtempSync(path.join(os.tmpdir(), "countries-"));
try {
  const features = buildFeatures(await readSource(process.argv[2] ?? SOURCE));
  const input = path.join(work, "countries.geojson");
  const encoded = path.join(work, "countries.json");
  fs.writeFileSync(input, JSON.stringify({ type: "FeatureCollection", features }));
  // No simplification: mapshaper only finds shared arcs and delta-encodes them.
  // fix-geometry undoes the self-crossings that snapping to the grid can cause.
  runMapshaper([
    "-i", input, "name=countries",
    "-o", encoded, "format=topojson", `quantization=${QUANTIZATION}`, "fix-geometry",
  ]);
  const topology = JSON.parse(fs.readFileSync(encoded, "utf8"));
  for (const geometry of topology.objects.countries.geometries) {
    const { id, name, iso2 } = geometry.properties;
    geometry.properties = { id, name, iso2: iso2 ?? null };
  }
  // Points that landed on the same grid cell as the one before: a [0, 0] step.
  topology.arcs = topology.arcs.map((arc) =>
    arc.filter(([dx, dy], i) => i === 0 || arc.length <= 2 || dx !== 0 || dy !== 0),
  );
  const count = validate(topology);
  const json = JSON.stringify(topology);
  fs.mkdirSync(path.dirname(OUTPUT), { recursive: true });
  fs.writeFileSync(OUTPUT, json);
  const kb = (bytes) => `${(bytes / 1000).toFixed(0)} kB`;
  process.stdout.write(
    `${count} features, ${kb(Buffer.byteLength(json))}, ${kb(gzipSync(json, { level: 9 }).length)} gzipped\n`,
  );
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
