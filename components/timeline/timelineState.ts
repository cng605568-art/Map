import { useEffect, useState, useSyncExternalStore } from "react";
import { create } from "zustand";
import { playback } from "@/lib/playbackEngine";
import { useWarStore, type WarStore } from "@/store/warStore";
import type { CameraPose } from "@/types/war";

/* ------------------------------------------------------------------ */
/* Layout                                                              */
/* ------------------------------------------------------------------ */

const NARROW_QUERY = "(max-width: 899.98px)";

interface DockState {
  /** Null until the user picks: then narrow screens start slim, wide ones open. */
  collapsed: boolean | null;
  setCollapsed(collapsed: boolean): void;
}

/** Outside the component, because cinema mode unmounts the timeline. */
const useDockStore = create<DockState>()((set) => ({
  collapsed: null,
  setCollapsed: (collapsed) => set({ collapsed }),
}));

function subscribeNarrow(onChange: () => void): () => void {
  const query = window.matchMedia(NARROW_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

export function useDockLayout() {
  const narrow = useSyncExternalStore(
    subscribeNarrow,
    () => window.matchMedia(NARROW_QUERY).matches,
    () => false,
  );
  const choice = useDockStore((s) => s.collapsed);
  const setCollapsed = useDockStore((s) => s.setCollapsed);
  return { narrow, collapsed: choice ?? narrow, setCollapsed };
}

/* ------------------------------------------------------------------ */
/* Selectors                                                           */
/* ------------------------------------------------------------------ */

/** Index of the keyframe under the playhead, or -1 while playing or between two. */
export function selectOpenIndex(s: WarStore): number {
  if (s.playback.status === "playing" || !Number.isInteger(s.playback.position)) return -1;
  return s.keyframes.findIndex((keyframe) => keyframe.id === s.activeKeyframeId);
}

export function selectSceneChanged(s: WarStore): boolean {
  const open = s.keyframes[selectOpenIndex(s)];
  return open !== undefined && open.scene !== s.scene;
}

/** Whether two poses would look different on screen, to within a couple of pixels. */
function framesDiffer(a: CameraPose, b: CameraPose): boolean {
  const pixelsPerDegree = (512 * 2 ** b.zoom) / 360;
  const degrees = Math.hypot(a.center[0] - b.center[0], a.center[1] - b.center[1]);
  return (
    degrees * pixelsPerDegree > 2 ||
    Math.abs(a.zoom - b.zoom) > 0.01 ||
    Math.abs(a.bearing - b.bearing) > 0.2 ||
    Math.abs(a.pitch - b.pitch) > 0.2
  );
}

/** Only matters while the camera follows keyframes; otherwise poses are never used. */
export function selectViewChanged(s: WarStore): boolean {
  const open = s.keyframes[selectOpenIndex(s)];
  return open !== undefined && s.settings.followCamera && framesDiffer(open.camera, s.camera);
}

/** Turns true only after `value` has stayed true for a while. */
export function useSettled(value: boolean, delayMs: number): boolean {
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    if (!value) return;
    const timer = setTimeout(() => setSettled(true), delayMs);
    return () => {
      clearTimeout(timer);
      setSettled(false);
    };
  }, [value, delayMs]);
  return value && settled;
}

/* ------------------------------------------------------------------ */
/* Actions                                                             */
/* ------------------------------------------------------------------ */

export function captureKeyframe(): void {
  if (useWarStore.getState().isPainting) return;
  playback.pause();
  useWarStore.getState().captureKeyframe();
}

export function deleteKeyframe(id: string): void {
  const before = useWarStore.getState();
  const index = before.keyframes.findIndex((keyframe) => keyframe.id === id);
  if (index === -1) return;
  const showsNeighbour = id === before.activeKeyframeId && before.keyframes.length > 1;
  // Keyframes have no undo of their own, so the deleted scene goes on the scene's undo stack.
  if (showsNeighbour && before.scene === before.keyframes[index]?.scene) before.checkpoint();
  before.removeKeyframe(id);
  const { activeKeyframeId: active, playback: now, toast } = useWarStore.getState();
  // A playhead resting between two keyframes may have lost one of them.
  if (active && (showsNeighbour || !Number.isInteger(now.position))) playback.open(active);
  toast(
    "info",
    showsNeighbour
      ? `Keyframe ${index + 1} deleted. Undo brings its scene back.`
      : `Keyframe ${index + 1} deleted.`,
  );
}

/** Moves a keyframe one place along the timeline. */
export function nudgeKeyframe(id: string, direction: -1 | 1): void {
  const { keyframes, moveKeyframe } = useWarStore.getState();
  const target = keyframes.findIndex((keyframe) => keyframe.id === id) + direction;
  if (target >= 0 && target < keyframes.length) moveKeyframe(id, target);
}

/* ------------------------------------------------------------------ */
/* Text                                                                */
/* ------------------------------------------------------------------ */

/** 83200 -> "1:23.2" */
export function formatTime(ms: number): string {
  const tenths = Math.floor(ms / 100 + 1e-6);
  const minutes = Math.floor(tenths / 600);
  const seconds = Math.floor((tenths % 600) / 10);
  return `${minutes}:${String(seconds).padStart(2, "0")}.${tenths % 10}`;
}

/** 2500 -> "2.5" */
export function formatSeconds(ms: number): string {
  return String(Math.round(ms / 10) / 100);
}
