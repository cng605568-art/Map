import { create } from "zustand";

export interface CountryHover {
  id: string;
  name: string;
  iso2: string | null;
  /** Faction holding the land under the pointer. */
  owner: { name: string; color: string } | null;
}

interface ToolStore {
  hover: CountryHover | null;
  /** The brush is lent to navigation: Space is held, or two fingers are down. */
  grabbing: boolean;
  setHover(hover: CountryHover | null): void;
  setGrabbing(grabbing: boolean): void;
}

/** Transient pointer feedback shared by the tools and their overlays. */
export const useToolStore = create<ToolStore>()((set) => ({
  hover: null,
  grabbing: false,
  setHover: (hover) => set({ hover }),
  setGrabbing: (grabbing) => set({ grabbing }),
}));
