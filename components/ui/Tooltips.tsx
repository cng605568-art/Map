"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

const SHOW_DELAY_MS = 450;
/** After one tooltip, its neighbours come up at once: that is somebody reading along a row. */
const WARM_MS = 300;
const GAP = 8;
const EDGE = 6;

interface Tip {
  anchor: HTMLElement;
  text: string;
}

function anchorOf(target: EventTarget | null): HTMLElement | null {
  return target instanceof Element ? target.closest<HTMLElement>("[data-tip]") : null;
}

/** With data-tip-truncated, only text that does not fit is worth repeating. */
function readTip(anchor: HTMLElement): Tip | null {
  const { tip, tipTruncated } = anchor.dataset;
  if (!tip) return null;
  if (tipTruncated !== undefined) {
    const label = anchor.querySelector(".truncate") ?? anchor;
    if (label.scrollWidth <= label.clientWidth) return null;
  }
  return { anchor, text: tip };
}

/**
 * One tooltip for every element with `data-tip`. Quicker than the browser's own,
 * which matters where the keyboard shortcut is the thing to learn. Set
 * data-tip-side="right" on a container to open beside it instead of below.
 */
export function Tooltips() {
  const [tip, setTip] = useState<Tip | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let timer = 0;
    /** Under the pointer now, shown or not, so that a click keeps its tooltip away. */
    let hovered: HTMLElement | null = null;
    let visible = false;
    let hiddenAt = -Infinity;

    const show = (anchor: HTMLElement) => {
      const next = anchor.isConnected ? readTip(anchor) : null;
      visible = next !== null;
      setTip(next);
    };
    const hide = () => {
      window.clearTimeout(timer);
      if (visible) hiddenAt = performance.now();
      visible = false;
      setTip(null);
    };

    const onPointerOver = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      const anchor = anchorOf(event.target);
      if (anchor === hovered) return;
      hide();
      hovered = anchor;
      if (!anchor) return;
      const warm = performance.now() - hiddenAt < WARM_MS;
      timer = window.setTimeout(() => show(anchor), warm ? 0 : SHOW_DELAY_MS);
    };
    const onLeave = () => {
      hovered = null;
      hide();
    };
    const onFocusIn = (event: FocusEvent) => {
      const anchor = anchorOf(event.target);
      if (anchor && anchor === event.target && anchor.matches(":focus-visible")) show(anchor);
    };

    const root = document.documentElement;
    document.addEventListener("pointerover", onPointerOver);
    root.addEventListener("pointerleave", onLeave);
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", hide);
    window.addEventListener("pointerdown", hide, true);
    window.addEventListener("keydown", hide, true);
    window.addEventListener("scroll", hide, true);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("pointerover", onPointerOver);
      root.removeEventListener("pointerleave", onLeave);
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", hide);
      window.removeEventListener("pointerdown", hide, true);
      window.removeEventListener("keydown", hide, true);
      window.removeEventListener("scroll", hide, true);
    };
  }, []);

  useLayoutEffect(() => {
    const node = ref.current;
    if (!node || !tip) return;
    const anchor = tip.anchor.getBoundingClientRect();
    const { offsetWidth: width, offsetHeight: height } = node;
    let left = anchor.left + anchor.width / 2 - width / 2;
    let top = anchor.bottom + GAP;
    if (tip.anchor.closest("[data-tip-side='right']")) {
      left = anchor.right + GAP;
      top = anchor.top + anchor.height / 2 - height / 2;
    } else if (top + height > window.innerHeight - EDGE) {
      top = anchor.top - height - GAP;
    }
    left = Math.max(EDGE, Math.min(left, window.innerWidth - width - EDGE));
    node.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
  }, [tip]);

  if (!tip) return null;
  return createPortal(
    // The element's own label and description already say this to a screen reader.
    <div ref={ref} aria-hidden className="tooltip">
      {tip.text}
    </div>,
    document.body,
  );
}
