import {
  Fragment,
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { playback } from "@/lib/playbackEngine";
import { useWarStore } from "@/store/warStore";
import { KeyframeChip } from "./KeyframeChip";
import { deleteKeyframe, nudgeKeyframe, selectSceneChanged } from "./timelineState";
import { TransitionField } from "./TransitionField";

const DRAG_START_PX = 5;
const EDGE_PX = 40;
const EDGE_SPEED = 9;
/** Room kept beside the open keyframe when it scrolls into view. */
const REVEAL_PX = 64;

interface Drag {
  id: string;
  /** How far the chip has been carried, in the strip's own coordinates. */
  offset: number;
  /** Where it would land, counted among the other keyframes. */
  target: number;
  /** Left edge of the insertion line. */
  line: number;
}

/** The list items holding keyframes; the ones between them hold transition times. */
function itemsIn(strip: HTMLElement): HTMLElement[] {
  return [...strip.querySelectorAll<HTMLElement>("[data-keyframe]")];
}

export function KeyframeStrip() {
  const keyframes = useWarStore((s) => s.keyframes);
  const activeId = useWarStore((s) => s.activeKeyframeId);
  const modified = useWarStore(selectSceneChanged);
  const stripRef = useRef<HTMLDivElement>(null);
  const stopDrag = useRef<(() => void) | null>(null);
  /** A drag ends in a click on the same chip; that one must not open it. */
  const swallowClick = useRef(false);
  const [drag, setDrag] = useState<Drag | null>(null);

  useEffect(() => () => stopDrag.current?.(), []);

  useEffect(() => {
    const strip = stripRef.current;
    const item = strip && itemsIn(strip).find((el) => el.dataset.keyframe === activeId);
    if (!strip || !item) return;
    const left = item.offsetLeft - REVEAL_PX;
    const right = item.offsetLeft + item.offsetWidth + REVEAL_PX - strip.clientWidth;
    const target = Math.min(Math.max(strip.scrollLeft, right), left);
    if (Math.abs(target - strip.scrollLeft) < 1) return;
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    strip.scrollTo({ left: target, behavior: calm ? "auto" : "smooth" });
  }, [activeId, keyframes.length]);

  const onOpen = useCallback((id: string) => {
    if (swallowClick.current) return;
    playback.open(id);
  }, []);

  const onPointerDown = useCallback((event: ReactPointerEvent<HTMLButtonElement>, id: string) => {
    swallowClick.current = false;
    const strip = stripRef.current;
    // Touch swipes the strip; the move buttons beside it reorder there.
    if (!strip || event.button !== 0 || event.pointerType === "touch") return;
    const { pointerId, clientX: startX } = event;
    const startScroll = strip.scrollLeft;
    let pointerX = startX;
    let frame = 0;
    let current: Drag | null = null;

    const update = () => {
      const bounds = strip.getBoundingClientRect();
      const x = pointerX - bounds.left + strip.scrollLeft;
      const others = itemsIn(strip).filter((el) => el.dataset.keyframe !== id);
      const target = others.filter((el) => el.offsetLeft + el.offsetWidth / 2 < x).length;
      const next = others[target];
      const last = others[others.length - 1];
      const line = next ? next.offsetLeft - 9 : last ? last.offsetLeft + last.offsetWidth + 6 : 0;
      current = { id, offset: pointerX - startX + strip.scrollLeft - startScroll, target, line };
      setDrag(current);
    };
    const scrollAtEdges = () => {
      const bounds = strip.getBoundingClientRect();
      const before = strip.scrollLeft;
      if (pointerX < bounds.left + EDGE_PX) strip.scrollLeft -= EDGE_SPEED;
      else if (pointerX > bounds.right - EDGE_PX) strip.scrollLeft += EDGE_SPEED;
      if (strip.scrollLeft !== before) update();
      frame = requestAnimationFrame(scrollAtEdges);
    };
    const onMove = (move: PointerEvent) => {
      if (move.pointerId !== pointerId) return;
      pointerX = move.clientX;
      if (!current && Math.abs(pointerX - startX) < DRAG_START_PX) return;
      if (!current) {
        swallowClick.current = true;
        frame = requestAnimationFrame(scrollAtEdges);
      }
      update();
    };
    const stop = () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onEscape, true);
      stopDrag.current = null;
      setDrag(null);
    };
    const onUp = (up: PointerEvent) => {
      if (up.pointerId !== pointerId) return;
      if (current) useWarStore.getState().moveKeyframe(id, current.target);
      stop();
    };
    const onCancel = (cancel: PointerEvent) => {
      if (cancel.pointerId === pointerId) stop();
    };
    const onEscape = (key: globalThis.KeyboardEvent) => {
      if (key.key !== "Escape" || !current) return;
      key.preventDefault();
      key.stopPropagation();
      stop();
    };
    stopDrag.current?.();
    stopDrag.current = stop;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onEscape, true);
  }, []);

  const onKeyDown = useCallback((event: KeyboardEvent<HTMLButtonElement>, id: string) => {
    // Enter and Space on a focused chip never follow a drag.
    swallowClick.current = false;
    const direction = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : null;
    if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      deleteKeyframe(id);
    } else if (direction !== null) {
      event.preventDefault();
      if (event.altKey) {
        nudgeKeyframe(id, direction);
        return;
      }
      const items = stripRef.current ? itemsIn(stripRef.current) : [];
      const next = items[items.findIndex((el) => el.dataset.keyframe === id) + direction];
      next?.querySelector("button")?.focus({ preventScroll: true });
      if (next?.dataset.keyframe) playback.open(next.dataset.keyframe);
    }
  }, []);

  if (keyframes.length === 0) {
    return (
      <p className="kf-empty">
        Set the opening situation, then capture your first keyframe. Move the fronts and capture
        again.
      </p>
    );
  }

  return (
    <div
      ref={stripRef}
      className="kf-strip"
      onWheel={(event) => {
        if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
          event.currentTarget.scrollLeft += event.deltaY;
        }
      }}
    >
      <ol className="kf-list" aria-label="Keyframes">
        {keyframes.map((keyframe, i) => (
          <Fragment key={keyframe.id}>
            <li
              className="kf-item"
              data-keyframe={keyframe.id}
              data-dragging={drag?.id === keyframe.id || undefined}
              style={
                drag?.id === keyframe.id
                  ? { transform: `translateX(${drag.offset}px)` }
                  : undefined
              }
            >
              <KeyframeChip
                keyframe={keyframe}
                index={i}
                active={keyframe.id === activeId}
                modified={modified && keyframe.id === activeId}
                onOpen={onOpen}
                onKeyDown={onKeyDown}
                onPointerDown={onPointerDown}
              />
            </li>
            {i < keyframes.length - 1 && (
              <li className="kf-item">
                <TransitionField
                  keyframeId={keyframe.id}
                  number={i + 1}
                  transitionMs={keyframe.transitionMs}
                />
              </li>
            )}
          </Fragment>
        ))}
      </ol>
      {drag && <span className="kf-line" style={{ left: drag.line }} />}
      {keyframes.length === 1 && (
        <p className="kf-hint">Move the fronts, change the date, then capture again.</p>
      )}
    </div>
  );
}
