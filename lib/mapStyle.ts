import type { ExpressionSpecification, SkySpecification, StyleSpecification } from "maplibre-gl";
import {
  SATELLITE_ATTRIBUTION,
  SATELLITE_TILES,
  TERRITORY_FILL_OPACITY,
  TERRITORY_LINE_WIDTH,
} from "@/lib/constants";
import type { CountryCollection, ProjectionMode } from "@/types/war";

export const SOURCES = {
  satellite: "satellite",
  satelliteBase: "satellite-base",
  territories: "territories",
  borders: "country-borders",
  countries: "countries",
} as const;

export const LAYERS = {
  ocean: "ocean",
  satelliteBase: "satellite-base",
  satellite: "satellite",
  territoryFill: "territory-fill",
  /** Both added by `territorySync`: land that is changing hands, and the light along it. */
  conquestFill: "conquest-fill",
  conquestLight: "conquest-light",
  borders: "country-borders",
  countryHoverFill: "country-hover-fill",
  /** Added by `territorySync`, below the core: a style cannot describe a custom layer. */
  territoryGlow: "territory-glow",
  territoryCore: "territory-core",
  countryHoverLine: "country-hover-line",
} as const;

export const EMPTY_COLLECTION: CountryCollection = { type: "FeatureCollection", features: [] };

/** Shown until the first tiles arrive and wherever a tile is missing. */
const DEEP_OCEAN = "#071526";

/**
 * Turns the imagery's teal seas navy and holds back its highlights, so the fronts
 * and the white HUD are the brightest things in the frame.
 */
const SATELLITE_GRADE = {
  "raster-hue-rotate": 12,
  "raster-contrast": 0.22,
  "raster-saturation": 0.06,
  "raster-brightness-max": 0.84,
} as const;

/** How much wider than at the default zoom the fronts are drawn, by zoom. */
const WIDTH_STOPS = [
  [1.5, 0.6],
  [4.1, 1],
  [8, 1.7],
] as const;

/**
 * A width that is `atDefault` px at the default zoom and swells gently as the
 * camera closes in, so the front keeps its weight in a zoomed-in shot.
 */
function widthByZoom(atDefault: number): ExpressionSpecification {
  const [far, middle, near] = WIDTH_STOPS;
  return [
    "interpolate",
    ["linear"],
    ["zoom"],
    far[0],
    atDefault * far[1],
    middle[0],
    atDefault * middle[1],
    near[0],
    atDefault * near[1],
  ];
}

/** The same swelling for what is drawn outside the style. */
export function widthScaleAt(zoom: number): number {
  const [far, middle, near] = WIDTH_STOPS;
  const [from, to] = zoom < middle[0] ? [far, middle] : [middle, near];
  const t = Math.min(1, Math.max(0, (zoom - from[0]) / (to[0] - from[0])));
  return from[1] + (to[1] - from[1]) * t;
}

const FILL: ExpressionSpecification = ["get", "fill"];
const BORDER: ExpressionSpecification = ["get", "border"];
/** Marks the feature that carries an area's outline, which is not the area itself at ±180°. */
const OUTLINED: ExpressionSpecification = ["==", ["get", "outlined"], true];
const HOVERED: ExpressionSpecification = ["boolean", ["feature-state", "hover"], false];

/** Space-side haze on the globe; a dim horizon when the flat map is pitched. */
const SKY: SkySpecification = {
  "sky-color": "#0a1c36",
  "horizon-color": "#5f86ad",
  "fog-color": "#18304d",
  "fog-ground-blend": 0.75,
  "horizon-fog-blend": 0.6,
  "sky-horizon-blend": 0.7,
  "atmosphere-blend": ["interpolate", ["linear"], ["zoom"], 0, 1, 4.5, 0.9, 7, 0],
};

export function buildMapStyle(projection: ProjectionMode, showBorders: boolean): StyleSpecification {
  return {
    version: 8,
    name: "Frontline satellite",
    projection: { type: projection },
    sky: SKY,
    sources: {
      [SOURCES.satellite]: {
        type: "raster",
        tiles: [SATELLITE_TILES],
        tileSize: 256,
        maxzoom: 18,
        attribution: SATELLITE_ATTRIBUTION,
      },
      // The whole world in 16 tiles, cached early by `tilePrefetch`: a cut to a new
      // region shows soft ground until the sharp tiles land, not a dark hole.
      [SOURCES.satelliteBase]: {
        type: "raster",
        tiles: [SATELLITE_TILES],
        tileSize: 256,
        minzoom: 2,
        maxzoom: 2,
      },
      [SOURCES.territories]: {
        type: "geojson",
        data: EMPTY_COLLECTION,
        // Finer than the default, which makes brush arcs look faceted.
        tolerance: 0.25,
        buffer: 64,
      },
      [SOURCES.borders]: { type: "geojson", data: EMPTY_COLLECTION, tolerance: 0.3, buffer: 16 },
      [SOURCES.countries]: {
        type: "geojson",
        data: EMPTY_COLLECTION,
        promoteId: "id",
        tolerance: 0.5,
        buffer: 32,
      },
    },
    layers: [
      { id: LAYERS.ocean, type: "background", paint: { "background-color": DEEP_OCEAN } },
      {
        id: LAYERS.satelliteBase,
        type: "raster",
        source: SOURCES.satelliteBase,
        paint: { ...SATELLITE_GRADE, "raster-fade-duration": 0 },
      },
      {
        id: LAYERS.satellite,
        type: "raster",
        source: SOURCES.satellite,
        paint: { ...SATELLITE_GRADE, "raster-fade-duration": 220 },
      },
      {
        id: LAYERS.territoryFill,
        type: "fill",
        source: SOURCES.territories,
        filter: ["==", ["geometry-type"], "Polygon"],
        paint: {
          "fill-color": FILL,
          "fill-opacity": TERRITORY_FILL_OPACITY,
          // `territorySync` hides and shows it from one frame to the next.
          "fill-opacity-transition": { duration: 0, delay: 0 },
          // The glow covers the edge; antialiasing would only add a seam under it.
          "fill-antialias": false,
        },
      },
      {
        id: LAYERS.borders,
        type: "line",
        source: SOURCES.borders,
        layout: {
          "line-join": "round",
          "line-cap": "round",
          visibility: showBorders ? "visible" : "none",
        },
        paint: { "line-color": "#ffffff", "line-opacity": 0.25, "line-width": 1 },
      },
      {
        id: LAYERS.countryHoverFill,
        type: "fill",
        source: SOURCES.countries,
        filter: ["==", ["geometry-type"], "Polygon"],
        layout: { visibility: "none" },
        paint: {
          "fill-color": "#ffffff",
          "fill-opacity": ["case", HOVERED, 0.2, 0],
          "fill-antialias": false,
        },
      },
      {
        id: LAYERS.territoryCore,
        type: "line",
        source: SOURCES.territories,
        filter: OUTLINED,
        layout: { "line-join": "round", "line-cap": "round" },
        paint: {
          "line-color": BORDER,
          "line-width": widthByZoom(TERRITORY_LINE_WIDTH),
          "line-blur": 0.35,
          "line-opacity": 1,
          "line-opacity-transition": { duration: 0, delay: 0 },
          // Drawn just inside its own land, so a front shows both sides' colours.
          "line-offset": widthByZoom(TERRITORY_LINE_WIDTH * 0.42),
        },
      },
      {
        id: LAYERS.countryHoverLine,
        type: "line",
        source: SOURCES.countries,
        filter: OUTLINED,
        layout: { "line-join": "round", "line-cap": "round", visibility: "none" },
        paint: {
          "line-color": "#ffffff",
          "line-width": 1.4,
          "line-opacity": ["case", HOVERED, 0.9, 0],
        },
      },
    ],
  };
}
