import type {
  BrushSettings,
  CameraPose,
  Faction,
  Flag,
  PlaybackSpeed,
  ProjectSettings,
  Scene,
  TroopToolSettings,
} from "@/types/war";

export const APP_NAME = "Frontline Studio";

export const DEFAULT_CAMERA: CameraPose = {
  center: [15.0, 50.0],
  zoom: 4.1,
  bearing: 0,
  pitch: 0,
};

export const BRUSH_MIN_KM = 10;
export const BRUSH_MAX_KM = 250;
export const MARKER_ROTATION_LIMIT = 60;
export const MARKER_SCALE_MIN = 0.5;
export const MARKER_SCALE_MAX = 2.5;
export const HISTORY_LIMIT = 100;
export const PLAYBACK_SPEEDS: readonly PlaybackSpeed[] = [1, 2, 4];
export const DEFAULT_TRANSITION_MS = 2500;

export const TERRITORY_FILL_OPACITY = 0.54;
export const TERRITORY_LINE_WIDTH = 2.2;

export const SATELLITE_TILES =
  "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}";
export const SATELLITE_ATTRIBUTION = "Imagery © Esri, Maxar, Earthstar Geographics";

/** Same-origin first; the CDN is only a fallback. */
export const COUNTRIES_URL = "/data/countries-50m.json";
export const COUNTRIES_FALLBACK_URL =
  "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_50m_admin_0_countries.geojson";
/** People, economy and capital of every country, for Battle mode. */
export const COUNTRY_STATS_URL = "/data/country-stats.json";
export const DEMO_SCENARIO_URL = "/scenarios/europe-1939.json";

export function countryFlag(code: string, label: string): Flag {
  return { id: `flag-${code}`, label, code, src: null };
}

export const DEFAULT_FACTIONS: readonly Faction[] = [
  {
    id: "red",
    name: "Red Faction",
    fill: "#dc2626",
    border: "#ff4d4d",
    flag: countryFlag("de", "Germany"),
    overlordId: null,
    hudVisible: true,
  },
  {
    id: "blue",
    name: "Blue Faction",
    fill: "#0284c7",
    border: "#38bdf8",
    flag: countryFlag("fr", "France"),
    overlordId: null,
    hudVisible: true,
  },
  {
    id: "purple",
    name: "Purple Faction",
    fill: "#7e22ce",
    border: "#c084fc",
    flag: countryFlag("ru", "Russia"),
    overlordId: null,
    hudVisible: true,
  },
];

/** Colours handed out to new factions, in order, skipping any already used. */
export const FACTION_PALETTE: readonly { fill: string; border: string }[] = [
  { fill: "#dc2626", border: "#ff4d4d" },
  { fill: "#0284c7", border: "#38bdf8" },
  { fill: "#7e22ce", border: "#c084fc" },
  { fill: "#16a34a", border: "#4ade80" },
  { fill: "#ea580c", border: "#fb923c" },
  { fill: "#ca8a04", border: "#fde047" },
  { fill: "#0d9488", border: "#2dd4bf" },
  { fill: "#db2777", border: "#f472b6" },
  { fill: "#4d7c0f", border: "#a3e635" },
  { fill: "#475569", border: "#cbd5e1" },
  { fill: "#92400e", border: "#fbbf24" },
  { fill: "#1d4ed8", border: "#93c5fd" },
];

export const EMPTY_SCENE: Scene = {
  date: "Nov 18, 1939",
  territories: {},
  casualties: { red: 0, blue: 0, purple: 0 },
  allies: {},
  troops: [],
  stamps: [],
  pip: null,
};

export const DEFAULT_BRUSH: BrushSettings = { radiusKm: 60, mode: "paint", landOnly: true };

export const DEFAULT_TROOP_TOOL: TroopToolSettings = {
  value: 249_578,
  opposingValue: 456_118,
  paired: true,
  autoAlign: true,
};

export const DEFAULT_SETTINGS: ProjectSettings = {
  projection: "mercator",
  showAtmosphere: true,
  showBorders: true,
  autoCasualties: true,
  attackerLossPerKm2: 1.4,
  defenderLossPerKm2: 2.1,
  followCamera: true,
  morphFronts: true,
  cinemaCredit: true,
};
