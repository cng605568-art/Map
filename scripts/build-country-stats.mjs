/**
 * Builds public/data/country-stats.json, which Battle mode uses to size armies
 * and to know which city has to fall.
 *
 *   node scripts/build-country-stats.mjs [admin-0-countries.geojson] [populated-places.geojson]
 *
 * Without arguments it downloads both from the Natural Earth repository (public
 * domain). Run it after build-countries.mjs: ids come from countries-50m.json.
 *
 * Output: { [countryId]: [people in thousands, GDP in million USD, city, lng, lat] }
 */
import fs from "node:fs";
import { booleanPointInPolygon, pointOnFeature } from "@turf/turf";
import { feature } from "topojson-client";

const BASE = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/";
const COUNTRIES = new URL("../public/data/countries-50m.json", import.meta.url);
const OUTPUT = new URL("../public/data/country-stats.json", import.meta.url);

/**
 * Parts that build-countries.mjs splits off, which Natural Earth counts with their
 * mother country. Rounded estimates: people in thousands, GDP in million USD.
 */
const PARTS = {
  GUF: [290, 5000], MTQ: [360, 9500], GLP: [380, 9500], REU: [860, 21000], MYT: [280, 2900],
  NJM: [0, 0], NSV: [3, 200], NLY: [26, 600], PMD: [250, 5500], PAZ: [240, 5000],
  ESC: [2200, 48000], USH: [1420, 95000], USK: [730, 55000], TKL: [1, 10], ECG: [30, 400],
  CHP: [8, 100], CXR: [2, 60], CCK: [1, 20], CRM: [2400, 7000],
};

async function read(location, file) {
  if (location) return JSON.parse(fs.readFileSync(location, "utf8"));
  const response = await fetch(BASE + file);
  if (!response.ok) throw new Error(`Download failed: ${response.status} ${file}`);
  return response.json();
}

const source = await read(process.argv[2], "ne_50m_admin_0_countries.geojson");
const places = await read(process.argv[3], "ne_10m_populated_places_simple.geojson");
const topology = JSON.parse(fs.readFileSync(COUNTRIES, "utf8"));
const { features } = feature(topology, topology.objects.countries);

const figures = new Map(
  source.features.map(({ properties: p }) => [
    p.ADM0_A3,
    [Math.max(0, Math.round(p.POP_EST / 1000)), Math.max(0, Math.round(p.GDP_MD))],
  ]),
);
const cities = places.features.map(({ properties: p }) => ({
  name: p.name.replace(/,\s+D\.C\.$/, ""),
  country: p.adm0_a3,
  isCapital: p.adm0cap === 1,
  people: p.pop_max,
  at: [p.longitude, p.latitude],
}));
const round = (value) => Math.round(value * 1000) / 1000;

const stats = {};
for (const country of features) {
  const { id } = country.properties;
  const own = cities.filter((city) => city.country === id || booleanPointInPolygon(city.at, country));
  const rank = (city) =>
    (city.isCapital && city.country === id ? 1e12 : 0) + (city.isCapital ? 1e11 : 0) + city.people;
  // Crimea and the overseas parts have no capital of their own: their largest town stands in.
  const inside = own.filter((city) => !(id in PARTS) || booleanPointInPolygon(city.at, country));
  const seat = inside.sort((a, b) => rank(b) - rank(a))[0];
  const [lng, lat] = seat?.at ?? pointOnFeature(country).geometry.coordinates;
  const [people, gdp] = PARTS[id] ?? figures.get(id) ?? [0, 0];
  stats[id] = [people, gdp, seat?.name ?? null, round(lng), round(lat)];
}

const json = JSON.stringify(stats);
fs.writeFileSync(OUTPUT, json);
process.stdout.write(`${Object.keys(stats).length} countries, ${(json.length / 1000).toFixed(0)} kB\n`);
