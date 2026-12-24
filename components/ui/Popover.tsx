"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { cx } from "@/lib/utils";

interface PopoverProps {
  open: boolean;
  onClose(): void;
  anchorRef: RefObject<HTMLElement | null>;
  label: string;
  /**
   * With "left", an ancestor of the anchor marked data-popover-edge is kept
   * clear as a whole, so the panel does not cover the form it belongs to.
   */
  side?: "top" | "bottom" | "left" | "right";
  className?: string;
  children: ReactNode;
}

const GAP = 8;
const FOCUSABLE = "a[href], button, input, select, textarea, [tabindex]";

function focusableIn(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (el) => el.tabIndex >= 0 && !el.matches(":disabled") && el.checkVisibility(),
  );
}

/** Anchored and kept inside the window. Escape or a press outside closes it. */
export function Popover({
  open,
  onClose,
  anchorRef,
  label,
  side = "bottom",
  className,
  children,
}: PopoverProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const anchor = anchorRef.current?.getBoundingClientRect();
      const panel = ref.current?.getBoundingClientRect();
      if (!anchor || !panel) return;
      let left = anchor.left + anchor.width / 2 - panel.width / 2;
      let top = anchor.bottom + GAP;
      if (side === "top") top = anchor.top - panel.height - GAP;
      if (side === "left" || side === "right") {
        const column = anchorRef.current?.closest("[data-popover-edge]")?.getBoundingClientRect();
        top = anchor.top + anchor.height / 2 - panel.height / 2;
        left =
          side === "left"
            ? (column ?? anchor).left - panel.width - GAP
            : anchor.right + GAP;
      }
      if (side === "bottom" && top + panel.height > window.innerHeight - GAP) {
        top = anchor.top - panel.height - GAP;
      }
      if (side === "top" && top < GAP) top = anchor.bottom + GAP;
      setPosition({
        left: Math.max(GAP, Math.min(left, window.innerWidth - panel.width - GAP)),
        top: Math.max(GAP, Math.min(top, window.innerHeight - panel.height - GAP)),
      });
    };
    place();
    const observer = new ResizeObserver(place);
    if (ref.current) observer.observe(ref.current);
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [open, side, anchorRef]);

  // Focus goes in when it opens, and back to the button when it closes.
  useLayoutEffect(() => {
    if (!open) return;
    const panel = ref.current;
    const anchor = anchorRef.current;
    // Next frame: the panel is hidden until placed, and its content may pick a better spot.
    const frame = requestAnimationFrame(() => {
      if (panel && !panel.contains(document.activeElement)) panel.focus({ preventScroll: true });
    });
    return () => {
      cancelAnimationFrame(frame);
      const active = document.activeElement;
      // Focus that already moved elsewhere, such as to another field, stays there.
      if (active && active !== document.body && !panel?.contains(active)) return;
      const target = anchor?.matches(FOCUSABLE) ? anchor : anchor && focusableIn(anchor)[0];
      target?.focus({ preventScroll: true });
    };
  }, [open, anchorRef]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (ref.current?.contains(target) || anchorRef.current?.contains(target)) return;
      onClose();
    };
    /** The panel sits at the end of the page, so Tab has to be kept from leaving it. */
    const keepTabInside = (e: KeyboardEvent) => {
      const panel = ref.current;
      if (!panel) return;
      const items = focusableIn(panel);
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      const outside = active === panel || !panel.contains(active);
      if (!outside && active !== (e.shiftKey ? first : last)) return;
      e.preventDefault();
      (e.shiftKey ? last : first)?.focus();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Tab") keepTabInside(e);
      if (e.key !== "Escape") return;
      e.stopPropagation();
      onClose();
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open, onClose, anchorRef]);

  if (!open) return null;
  return createPortal(
    <div
      ref={ref}
      role="dialog"
      aria-label={label}
      tabIndex={-1}
      className={cx(
        "fixed z-50 max-h-[calc(100dvh-16px)] overflow-y-auto rounded-panel border border-white/15 bg-chrome-900 p-3 text-chrome-100 shadow-2xl outline-none",
        className,
      )}
      style={{
        left: position?.left ?? 0,
        top: position?.top ?? 0,
        visibility: position ? "visible" : "hidden",
      }}
    >
      {children}
    </div>,
    document.body,
  );
}
