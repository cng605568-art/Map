import { create } from "zustand";
import { DEMO_SCENARIO_URL } from "@/lib/constants";
import { downloadProject, importProjectFile, parseProjectFile } from "@/lib/projectIO";
import { useWarStore, type WarStore } from "@/store/warStore";
import type { ProjectFile } from "@/types/war";
import { useInspectorStore } from "./panels/inspectorStore";

/* Shell-only UI state, kept out of the project store so it never reaches a save file. */

export type EditorDialog = { type: "shortcuts" } | { type: "new" } | { type: "open"; file: File };

interface EditorUi {
  dialog: EditorDialog | null;
  /** A file that could be a project is being dragged over the window. */
  dropActive: boolean;
  show(dialog: EditorDialog): void;
  /** Closes only its own dialog: the native close event can land after the next one opens. */
  close(type: EditorDialog["type"]): void;
  setDropActive(active: boolean): void;
}

export const useEditorUi = create<EditorUi>()((set) => ({
  dialog: null,
  dropActive: false,
  show: (dialog) => set({ dialog }),
  close: (type) => set((s) => (s.dialog?.type === type ? { dialog: null } : s)),
  setDropActive: (dropActive) => set((s) => (s.dropActive === dropActive ? s : { dropActive })),
}));

/** Where shortcuts use the Command key and are written with its symbol. */
export function isApple(): boolean {
  return typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent);
}

/** "Ctrl+Z", or "⌘Z" on a Mac. */
export function commandShortcut(key: string): string {
  return isApple() ? `⌘${key}` : `Ctrl+${key}`;
}

/* ------------------------------------------------------------------ */
/* Unsaved work                                                        */
/* ------------------------------------------------------------------ */

type Baseline = Pick<WarStore, "past" | "keyframes" | "projectName">;

let baseline: Baseline | null = null;

/** Record the current project as matching a file (or the demo) the user can get back. */
export function markProjectSaved(): void {
  const { past, keyframes, projectName } = useWarStore.getState();
  baseline = { past, keyframes, projectName };
}

/**
 * Compares the undo stack rather than the scene, because playback also writes
 * scenes and watching a time-lapse is not an edit.
 */
export function hasUnsavedWork(): boolean {
  const s = useWarStore.getState();
  if (baseline) {
    return (
      baseline.past !== s.past ||
      baseline.keyframes !== s.keyframes ||
      baseline.projectName !== s.projectName
    );
  }
  return (
    s.past.length > 0 ||
    s.keyframes.length > 0 ||
    s.scene.troops.length > 0 ||
    s.scene.stamps.length > 0 ||
    Object.values(s.scene.territories).some(Boolean)
  );
}

/* ------------------------------------------------------------------ */
/* Actions                                                             */
/* ------------------------------------------------------------------ */

function messageOf(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

export function saveProject(): boolean {
  const { toast } = useWarStore.getState();
  try {
    downloadProject();
    markProjectSaved();
    toast("success", "Project file saved to your downloads.");
    return true;
  } catch (error) {
    toast("error", messageOf(error, "The project file could not be saved."));
    return false;
  }
}

/** Replaces the current project without asking. */
export async function importProject(file: File): Promise<void> {
  try {
    await importProjectFile(file);
    markProjectSaved();
  } catch (error) {
    useWarStore
      .getState()
      .toast("error", messageOf(error, `${file.name} is not a Frontline Studio project.`));
  }
}

/** Opens a project file, asking first when that would throw away unsaved work. */
export function openProjectFile(file: File): void {
  if (hasUnsavedWork()) useEditorUi.getState().show({ type: "open", file });
  else void importProject(file);
}

/** Must run inside a click or key press, or the browser refuses to show the picker. */
export function pickProjectFile(): void {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".json,application/json";
  input.hidden = true;
  const cleanUp = () => input.remove();
  input.addEventListener("cancel", cleanUp);
  input.addEventListener("change", () => {
    const file = input.files?.[0];
    cleanUp();
    if (file) openProjectFile(file);
  });
  document.body.append(input);
  input.click();
}

export async function fetchDemoProject(signal?: AbortSignal): Promise<ProjectFile> {
  const response = await fetch(DEMO_SCENARIO_URL, { signal });
  if (!response.ok) throw new Error(`The demo could not be loaded (${response.status}).`);
  return parseProjectFile(await response.text());
}

export function startBlankProject(): void {
  const { newProject, setTool } = useWarStore.getState();
  newProject();
  // On an empty map, handing out countries comes before moving any front.
  setTool("country");
  useInspectorStore.getState().setInspector({ editingFactionId: null, renamingFactionId: null });
  markProjectSaved();
}

export async function loadDemoProject(): Promise<void> {
  const project = await fetchDemoProject();
  useWarStore.getState().loadProject(project);
  markProjectSaved();
}
