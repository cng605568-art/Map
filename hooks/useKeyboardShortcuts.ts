import { useEffect } from "react";
import {
  pickProjectFile,
  saveProject,
  useEditorUi,
} from "@/components/editor/projectActions";
import { togglePause } from "@/components/fight/fightActions";
import { isAway } from "@/hooks/useAway";
import { playback } from "@/lib/playbackEngine";
import { useBattleStore } from "@/store/battleStore";
import { selectInFight, useFightStore } from "@/store/fightStore";
import { useWarStore } from "@/store/warStore";
import type { ToolId } from "@/types/war";

/** Longer presses of Space are a hold-to-pan with the brush, not a tap. */
const TAP_MS = 250;
const RADIUS_STEP_KM = 5;
const RADIUS_STEP_LARGE_KM = 25;

const TOOL_KEYS: Readonly<Record<string, ToolId>> = {
  v: "pan",
  c: "country",
  b: "brush",
  t: "troops",
  s: "stamp",
};

/** Inputs that take no text, so letters and Space are still free after using them. */
const NON_TEXT_INPUTS = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target.closest("textarea, select")) return true;
  return target instanceof HTMLInputElement && !NON_TEXT_INPUTS.has(target.type);
}

function isDialogOpen(): boolean {
  return document.querySelector("dialog[open]") !== null;
}

/** Controls that Space presses. Sliders and the map have no use for it. */
function isPressable(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.matches("button, summary, a[href], input:not([type='range'])")
  );
}

function inPopover(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('[role="dialog"]') !== null;
}

function typesAscii(event: KeyboardEvent): boolean {
  return /^[\x20-\x7e]$/.test(event.key);
}

/** The typed letter, or the key's position on layouts that do not type Latin letters. */
function letterOf(event: KeyboardEvent): string | null {
  if (/^[a-z]$/i.test(event.key)) return event.key.toLowerCase();
  if (typesAscii(event)) return null;
  return /^Key([A-Z])$/.exec(event.code)?.[1]?.toLowerCase() ?? null;
}

/** By position, so the row works on layouts where digits need Shift. */
function digitOf(event: KeyboardEvent): number | null {
  const match = /^(?:Digit|Numpad)([1-9])$/.exec(event.code);
  return match ? Number(match[1]) : null;
}

function keyframeStepOf(event: KeyboardEvent): -1 | 1 | null {
  const byPosition = !typesAscii(event) && !event.shiftKey;
  if (event.key === "," || (byPosition && event.code === "Comma")) return -1;
  if (event.key === "." || (byPosition && event.code === "Period")) return 1;
  return null;
}

/** A video is being made of what is on stage, so nothing may touch it. */
function isFilming(): boolean {
  return (
    useBattleStore.getState().phase === "filming" ||
    useFightStore.getState().phase === "filming"
  );
}

function isInFight(): boolean {
  return selectInFight(useFightStore.getState());
}

function nudgeRadius(direction: -1 | 1, large: boolean): void {
  const { brush, setBrush } = useWarStore.getState();
  const step = large ? RADIUS_STEP_LARGE_KM : RADIUS_STEP_KM;
  setBrush({ radiusKm: brush.radiusKm + direction * step });
}

function toggleErase(): void {
  const { tool, brush, setTool, setBrush } = useWarStore.getState();
  if (tool !== "brush") {
    // From another tool, E means "give me the eraser", whatever the brush was last set to.
    setTool("brush");
    setBrush({ mode: "erase" });
    return;
  }
  setBrush({ mode: brush.mode === "erase" ? "paint" : "erase" });
}

function captureKeyframe(): void {
  if (useWarStore.getState().playback.status === "playing") playback.pause();
  const id = useWarStore.getState().captureKeyframe();
  const { keyframes, toast } = useWarStore.getState();
  toast("success", `Keyframe ${keyframes.findIndex((k) => k.id === id) + 1} captured.`);
}

/**
 * Save and open work from inside fields and dialogs too, where the browser would
 * otherwise save the web page or open a file over the app.
 */
function handleFileCommand(event: KeyboardEvent): boolean {
  const letter = event.shiftKey ? null : letterOf(event);
  if (letter !== "s" && letter !== "o") return false;
  if (event.repeat) return true;
  if (isAway()) {
    useWarStore
      .getState()
      .toast(
        "info",
        isInFight()
          ? "Go back to the editor to open and save projects."
          : "Go back to the editor to open and save projects. Edit it keeps a battle.",
      );
    return true;
  }
  if (letter === "s") {
    // Leaving the field commits what was typed, so the file has it.
    const field = document.activeElement;
    if (isTyping(field) && field instanceof HTMLElement) field.blur();
    saveProject();
  } else if (!useWarStore.getState().cinema && !isDialogOpen()) {
    // Its confirmation lives in the top bar, which cinema mode removes.
    pickProjectFile();
  }
  return true;
}

/** Returns true when the key was ours. */
function handleHistoryCommand(event: KeyboardEvent): boolean {
  const { undo, redo } = useWarStore.getState();
  if (isAway()) return false;
  const letter = letterOf(event);
  if (letter === "z" && !event.shiftKey) undo();
  else if (letter === "z" || letter === "y") redo();
  else return false;
  return true;
}

/** Returns true when the key was ours. */
function handleKey(event: KeyboardEvent): boolean {
  const state = useWarStore.getState();

  if (event.key === "Escape") {
    if (state.cinema) state.setCinema(false);
    else if (state.selection) state.select(null);
    else return false;
    return true;
  }
  // A fight has no map: nothing to delete, step through or draw on.
  if (isInFight() && event.key !== "?" && letterOf(event) !== "h") return false;
  if (event.key === "Delete" || event.key === "Backspace") {
    if (!state.selection || state.playback.status === "playing") return false;
    state.removeMarker(state.selection);
    return true;
  }
  if (inPopover(event.target)) return false;

  if (event.key === "?") {
    if (state.cinema) return false;
    useEditorUi.getState().show({ type: "shortcuts" });
    return true;
  }
  const step = keyframeStepOf(event);
  if (step !== null) {
    if (step === -1) playback.previous();
    else playback.next();
    return true;
  }
  if (!event.repeat && !event.shiftKey && letterOf(event) === "h") {
    state.setCinema(!state.cinema);
    return true;
  }
  // The rest edits, and a battle is only watched.
  if (isAway()) return false;

  if (event.code === "BracketLeft" || event.key === "[") {
    nudgeRadius(-1, event.shiftKey);
    return true;
  }
  if (event.code === "BracketRight" || event.key === "]") {
    nudgeRadius(1, event.shiftKey);
    return true;
  }

  // Everything below switches a mode or adds something: once per press.
  if (event.repeat || event.shiftKey) return false;

  const digit = digitOf(event);
  if (digit !== null) {
    const faction = state.factions[digit - 1];
    if (!faction) return false;
    state.setActiveFaction(faction.id);
    return true;
  }

  const letter = letterOf(event);
  if (letter === null) return false;
  const tool = TOOL_KEYS[letter];
  if (tool) state.setTool(tool);
  else if (letter === "e") toggleErase();
  else if (letter === "k") captureKeyframe();
  else return false;
  return true;
}

export function useKeyboardShortcuts(): void {
  useEffect(() => {
    /** Set while a Space press that belongs to us is down. */
    let space: { at: number; canToggle: boolean } | null = null;
    /** Whoever moves around with Tab expects Space to press the control in focus. */
    let tabbing = false;

    const onSpaceDown = (event: KeyboardEvent) => {
      if (event.shiftKey || inPopover(event.target)) return;
      if (tabbing && isPressable(event.target)) return;
      // Stops page scroll, and stops the last clicked button from firing again.
      event.preventDefault();
      if (event.repeat || space) return;
      if (isInFight()) {
        space = { at: performance.now(), canToggle: false };
        togglePause();
        return;
      }
      const { tool, isPainting } = useWarStore.getState();
      const holdPans = tool === "brush";
      space = { at: performance.now(), canToggle: holdPans && !isPainting };
      if (!holdPans) playback.toggle();
    };

    const onAnyKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Tab") tabbing = true;
    };

    const onKeyDown = (event: KeyboardEvent) => {
      // Alt also rules out AltGr, which types characters on many layouts.
      if (event.isComposing || event.altKey) return;
      const command = event.ctrlKey || event.metaKey;
      if (command && handleFileCommand(event)) {
        event.preventDefault();
        return;
      }
      if (isTyping(event.target) || isDialogOpen() || isFilming()) return;
      if (event.code === "Space") {
        if (!command) onSpaceDown(event);
        return;
      }
      if (event.defaultPrevented) return;
      if (command) {
        if (handleHistoryCommand(event)) event.preventDefault();
        return;
      }
      // Swapping tools or layout mid-stroke would cut the stroke short.
      if (useWarStore.getState().isPainting) return;
      if (handleKey(event)) event.preventDefault();
    };

    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code !== "Space" || !space) return;
      event.preventDefault();
      const tapped = space.canToggle && performance.now() - space.at < TAP_MS;
      space = null;
      if (tapped) playback.toggle();
    };

    const onPointerDown = () => {
      tabbing = false;
      if (space) space.canToggle = false;
    };
    const onBlur = () => {
      space = null;
    };

    window.addEventListener("keydown", onAnyKeyDown, true);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onAnyKeyDown, true);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("blur", onBlur);
    };
  }, []);
}
