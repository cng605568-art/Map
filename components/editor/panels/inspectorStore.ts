import { create } from "zustand";
import type { FactionId } from "@/types/war";

interface InspectorState {
  /** Narrow screens only: whether the inspector sheet is showing. */
  sheetOpen: boolean;
  /**
   * Whose editor is unfolded. It stays put when another faction is picked, or the
   * list would shift under the pointer between two clicks.
   */
  editingFactionId: FactionId | null;
  settingsOpen: boolean;
  /** A faction whose name field should take focus: just added, or double-clicked. */
  renamingFactionId: FactionId | null;
  setInspector(patch: Partial<Omit<InspectorState, "setInspector">>): void;
}

/**
 * What is expanded in the sidebars. Lives outside the components because cinema
 * mode unmounts them, and coming back should not collapse everything.
 */
export const useInspectorStore = create<InspectorState>()((set) => ({
  sheetOpen: false,
  editingFactionId: null,
  settingsOpen: false,
  renamingFactionId: null,
  setInspector: (patch) => set(patch),
}));

/** Below this width the inspector is a sheet; keep in step with editor.css. */
export const NARROW_QUERY = "(max-width: 899.98px)";
export const INSPECTOR_ID = "inspector";
export const INSPECTOR_TOGGLE_ID = "inspector-toggle";
