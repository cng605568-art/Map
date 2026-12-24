"use client";

import { Minimize2 } from "lucide-react";
import { useEffect, useState } from "react";
import { useWarStore } from "@/store/warStore";
import { onPhoneScreenLeft, restorePhoneScreen } from "./cinemaScreen";
import "./topbar.css";

const BUTTON_IDLE_MS = 1500;
/** A finger has to travel to the corner first. */
const BUTTON_IDLE_TOUCH_MS = 3000;
const CURSOR_IDLE_MS = 2000;
/** The corner where the "Cinema mode" button was: the first place people look. */
const CORNER = { width: 96, height: 56 };
/** Has to be left before the corner counts. Larger, so that it covers that whole button. */
const START_ZONE = { width: 240, height: 120 };
const TAP_SLOP_PX = 10;

function isWithin(zone: { width: number; height: number }, x: number, y: number): boolean {
  return window.innerWidth - x <= zone.width && y <= zone.height;
}

function ExitButton() {
  const setCinema = useWarStore((s) => s.setCinema);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const root = document.documentElement;
    let buttonTimer = 0;
    let cursorTimer = 0;
    let last: { x: number; y: number } | null = null;
    let press: { x: number; y: number } | null = null;
    // The click that starts cinema mode leaves the pointer in the corner. It has
    // to leave and come back, or every recording would open with this button.
    let hasLeft = false;

    const reveal = (idleMs: number) => {
      setVisible(true);
      window.clearTimeout(buttonTimer);
      buttonTimer = window.setTimeout(() => setVisible(false), idleMs);
    };
    const wakeCursor = () => {
      delete root.dataset.cursorIdle;
      window.clearTimeout(cursorTimer);
      cursorTimer = window.setTimeout(() => {
        root.dataset.cursorIdle = "";
      }, CURSOR_IDLE_MS);
    };

    const onMove = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      const { clientX: x, clientY: y } = event;
      const moved = last !== null && (last.x !== x || last.y !== y);
      const first = last === null;
      last = { x, y };
      if (!isWithin(START_ZONE, x, y)) hasLeft = true;
      // Browsers also send moves when the layout shifts under a resting pointer.
      if (!moved && !first) return;
      wakeCursor();
      if (moved && hasLeft && isWithin(CORNER, x, y)) reveal(BUTTON_IDLE_MS);
    };
    const onDown = (event: PointerEvent) => {
      press = event.pointerType === "touch" ? { x: event.clientX, y: event.clientY } : null;
      if (event.pointerType !== "touch") wakeCursor();
    };
    // Only a tap: panning or painting by touch should stay clean on video.
    const onUp = (event: PointerEvent) => {
      if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) < TAP_SLOP_PX) {
        reveal(BUTTON_IDLE_TOUCH_MS);
      }
      press = null;
    };

    wakeCursor();
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("pointerup", onUp, true);
    return () => {
      window.clearTimeout(buttonTimer);
      window.clearTimeout(cursorTimer);
      delete root.dataset.cursorIdle;
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("pointerup", onUp, true);
    };
  }, []);

  return (
    <button
      type="button"
      className="cinema-exit"
      data-visible={visible || undefined}
      aria-label="Exit cinema mode"
      title="Exit cinema mode (H or Esc)"
      onClick={() => setCinema(false)}
    >
      <Minimize2 size={14} aria-hidden />
      Exit
    </button>
  );
}

/** Way out of cinema mode for people without the H key to hand. Renders nothing otherwise. */
export function CinemaControls() {
  const cinema = useWarStore((s) => s.cinema);

  useEffect(() => {
    if (!cinema) return;
    const stop = onPhoneScreenLeft(() => useWarStore.getState().setCinema(false));
    return () => {
      stop();
      restorePhoneScreen();
    };
  }, [cinema]);

  return cinema ? <ExitButton /> : null;
}
