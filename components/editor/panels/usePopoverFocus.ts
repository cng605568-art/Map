"use client";

import { useEffect, type RefObject } from "react";

/**
 * Moves focus into a popover once it is showing. `autoFocus` cannot: a popover
 * is still hidden, waiting for its position, when React would apply it.
 */
export function usePopoverFocus(
  containerRef: RefObject<HTMLElement | null>,
  selector: string,
  /** Focusing a text field on a phone raises the keyboard over the content. */
  skipOnTouch = false,
): void {
  useEffect(() => {
    if (skipOnTouch && window.matchMedia("(pointer: coarse)").matches) return;
    const frame = requestAnimationFrame(() => {
      containerRef.current?.querySelector<HTMLElement>(selector)?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [containerRef, selector, skipOnTouch]);
}
