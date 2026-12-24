import { useEffect, useState } from "react";
import { accentFor } from "@/components/editor/accent";
import {
  fetchDemoProject,
  hasUnsavedWork,
  markProjectSaved,
  openProjectFile,
  useEditorUi,
} from "@/components/editor/projectActions";
import { restoreAutosave, startAutosave } from "@/lib/autosave";
import { APP_NAME } from "@/lib/constants";
import { getGeoClient } from "@/lib/geoClient";
import { playback } from "@/lib/playbackEngine";
import { selectInBattle, useBattleStore } from "@/store/battleStore";
import { selectActiveFaction, useWarStore } from "@/store/warStore";

/** Silence for this long means the drag has left the window. */
const DRAG_IDLE_MS = 400;
/** After this long, let people start on a blank map, whatever storage or the network is up to. */
const OPENING_LIMIT_MS = 6000;

/** Shared by every mount, so strict mode's second pass does not load twice. */
let opening: Promise<void> | null = null;

async function openLastOrDemo(): Promise<void> {
  const limit = AbortSignal.timeout(OPENING_LIMIT_MS);
  // One that arrives after the limit must not replace what somebody has started since.
  if (await restoreAutosave(() => !hasUnsavedWork())) return;
  const { loadProject, toast } = useWarStore.getState();
  try {
    loadProject(await fetchDemoProject(limit));
    markProjectSaved();
  } catch {
    toast("info", "The demo did not load, so this is a blank map. You can load it from New.");
  }
}

function attachDocumentSync(): () => void {
  const stopTitle = useWarStore.subscribe(
    (s) => s.projectName,
    (name) => {
      document.title = `${name} - ${APP_NAME}`;
    },
    { fireImmediately: true },
  );
  // On the root element, so that popovers and dialogs outside the app frame inherit it.
  const stopAccent = useWarStore.subscribe(
    (s) => selectActiveFaction(s)?.border,
    (border) => {
      if (border) document.documentElement.style.setProperty("--accent", accentFor(border));
    },
    { fireImmediately: true },
  );
  return () => {
    stopTitle();
    stopAccent();
    document.documentElement.style.removeProperty("--accent");
  };
}

/** Whether a dragged file could be a project. Its name stays hidden until it is dropped. */
function couldBeProject(data: DataTransfer | null): boolean {
  if (!data?.types.includes("Files")) return false;
  const files = [...data.items].filter((item) => item.kind === "file");
  // Windows often reports no type at all for .json.
  return files.length === 0 || files.some((f) => f.type === "" || f.type.endsWith("json"));
}

function isProjectFile(file: File): boolean {
  return file.type.endsWith("json") || /\.json$/i.test(file.name);
}

/** Opens a project dropped anywhere, unless something under the pointer wants the file. */
function attachProjectDrop(): () => void {
  let timer = 0;
  const { setDropActive } = useEditorUi.getState();
  const isBusy = () =>
    useWarStore.getState().cinema ||
    selectInBattle(useBattleStore.getState()) ||
    document.querySelector("dialog[open]") !== null;
  const stop = () => {
    window.clearTimeout(timer);
    setDropActive(false);
  };

  const onDragOver = (event: DragEvent) => {
    const data = event.dataTransfer;
    if (!data?.types.includes("Files")) return;
    if (event.defaultPrevented && data.dropEffect !== "none") {
      stop();
      return;
    }
    // Without this the browser would open the file and leave the app.
    event.preventDefault();
    if (isBusy() || !couldBeProject(data)) {
      data.dropEffect = "none";
      return;
    }
    data.dropEffect = "copy";
    setDropActive(true);
    window.clearTimeout(timer);
    timer = window.setTimeout(stop, DRAG_IDLE_MS);
  };

  const onDrop = (event: DragEvent) => {
    stop();
    if (event.defaultPrevented || !event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    if (isBusy()) return;
    const file = [...event.dataTransfer.files].find(isProjectFile);
    if (file) openProjectFile(file);
    else useWarStore.getState().toast("info", "Drop a project file ending in .json to open it.");
  };

  window.addEventListener("dragover", onDragOver);
  window.addEventListener("drop", onDrop);
  return () => {
    stop();
    window.removeEventListener("dragover", onDragOver);
    window.removeEventListener("drop", onDrop);
  };
}

/** Returns whether the editor has a project to show: the last one, the demo or a blank map. */
export function useAppLifecycle(): boolean {
  const [opened, setOpened] = useState(false);

  useEffect(() => {
    let unmounted = false;
    let stopAutosave: (() => void) | null = null;
    const detach = [attachDocumentSync(), attachProjectDrop()];

    const limit = window.setTimeout(() => setOpened(true), OPENING_LIMIT_MS);
    opening ??= openLastOrDemo();
    void opening.then(() => {
      if (unmounted) return;
      window.clearTimeout(limit);
      setOpened(true);
      stopAutosave = startAutosave();
    });

    return () => {
      unmounted = true;
      window.clearTimeout(limit);
      // Both start again on next use, so a remount works.
      playback.dispose();
      getGeoClient().dispose();
      stopAutosave?.();
      for (const stop of detach) stop();
    };
  }, []);

  return opened;
}
