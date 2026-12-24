import type { Map as MapLibreMap } from "maplibre-gl";
import { create } from "zustand";
import type { CountryCollection } from "@/types/war";

/**
 * Non-serialisable singletons shared by the map and everything drawn on it.
 * Kept apart from the project store so they never leak into history or exports.
 */
interface MapStore {
  /** Set once the style has loaded; null before mount and after unmount. */
  map: MapLibreMap | null;
  countries: CountryCollection | null;
  countriesError: string | null;
  setMap(map: MapLibreMap | null): void;
  setCountries(countries: CountryCollection): void;
  setCountriesError(message: string | null): void;
}

export const useMapStore = create<MapStore>()((set) => ({
  map: null,
  countries: null,
  countriesError: null,
  setMap: (map) => set({ map }),
  setCountries: (countries) => set({ countries, countriesError: null }),
  setCountriesError: (countriesError) => set({ countriesError }),
}));
