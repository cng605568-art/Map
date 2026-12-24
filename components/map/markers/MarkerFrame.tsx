import type { Map as MapLibreMap } from "maplibre-gl";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { cx } from "@/lib/utils";
import { useWarStore } from "@/store/warStore";
import type { LngLat, Selection } from "@/types/war";
import { patchMarker, useFocusRequest } from "./markerActions";
import { normalizeDegrees } from "./markerMath";
import { MarkerPopover } from "./MarkerPopover";
import { createLiveEdit } from "./useLiveEdit";
import { useMapMarker } from "./useMapMarker";
import { useMarkerDrag } from "./useMarkerDrag";

interface MarkerFrameProps {
  map: MapLibreMap;
  type: NonNullable<Selection>["type"];
  id: string;
  position: LngLat;
  rotation: number;
  /** Furthest turn either way: 60 for counters, 180 for stamps. */
  rotationLimit: number;
  scale: number;
  opacity?: number;
  /** Accessible name, e.g. "Troop counter, 249,578". */
  label: string;
  popoverLabel: string;
  selected: boolean;
  /** False in cinema mode and playback: nothing but the artwork remains. */
  interactive: boolean;
  /** Decides, once per mount, whether to play the entrance. */
  isFresh(id: string): boolean;
  /** Popover contents. Only called while it is open. */
  renderEditor(): ReactNode;
  children: ReactNode;
}

interface Turn {
  pointerId: number;
  centreX: number;
  centreY: number;
  /** Marker rotation minus pointer angle at the moment of grabbing. */
  lead: number;
}

/** Everything counters and stamps share: anchoring, dragging, turning, selecting. */
export function MarkerFrame({
  map,
  type,
  id,
  position,
  rotation,
  rotationLimit,
  scale,
  opacity,
  label,
  popoverLabel,
  selected,
  interactive,
  isFresh,
  renderEditor,
  children,
}: MarkerFrameProps) {
  const open = selected && interactive;
  const zIndex = open ? 5 : type === "troop" ? 3 : 2;
  const { element, marker, attached } = useMapMarker(map, position, zIndex);
  const drag = useMarkerDrag(map, marker, { type, id }, interactive);
  const body = useRef<HTMLButtonElement>(null);
  const turn = useRef<Turn | null>(null);
  const isFading = opacity !== undefined;
  const [turnEdit] = useState(createLiveEdit);
  const [turning, setTurning] = useState(false);

  useLayoutEffect(() => {
    // Counters of a battle fade in by themselves.
    const fadesIn = type === "troop" && isFading;
    if (isFresh(id) && !fadesIn) body.current?.setAttribute("data-fresh", "");
  }, [id, isFresh, type, isFading]);

  const close = useCallback(() => {
    const focused = document.activeElement;
    useWarStore.getState().select(null);
    // Hand the keyboard back to the marker, unless the user is already elsewhere.
    if (!focused || focused === document.body || focused.closest("[data-marker-popover]")) {
      body.current?.focus({ preventScroll: true });
    }
  }, []);

  const select = () => useWarStore.getState().select({ type, id });

  const onTurnStart = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0 || !event.isPrimary) return;
    // The marker element is centred on its point, so its box gives the pivot.
    const box = element.getBoundingClientRect();
    const centreX = box.left + box.width / 2;
    const centreY = box.top + box.height / 2;
    const angle = Math.atan2(event.clientY - centreY, event.clientX - centreX) * (180 / Math.PI);
    turn.current = { pointerId: event.pointerId, centreX, centreY, lead: rotation - angle };
    turnEdit.begin();
    setTurning(true);
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onTurnMove = (event: ReactPointerEvent<HTMLElement>) => {
    const held = turn.current;
    if (!held || held.pointerId !== event.pointerId) return;
    const angle =
      Math.atan2(event.clientY - held.centreY, event.clientX - held.centreX) * (180 / Math.PI);
    const step = event.shiftKey ? 5 : 1;
    const free = Math.round(normalizeDegrees(angle + held.lead) / step) * step;
    const next = Math.max(-rotationLimit, Math.min(rotationLimit, free));
    if (next === rotation) return;
    turnEdit.apply(() => patchMarker({ type, id }, { rotation: next }, true));
  };

  const onTurnEnd = () => {
    turn.current = null;
    setTurning(false);
  };

  // Undo or a mode switch can take the handle away before the pointer lets go of it.
  useEffect(() => {
    if (open) return;
    turn.current = null;
    setTurning(false);
  }, [open]);

  return (
    <>
      {createPortal(
        <div
          className={cx("marker-rotor", `marker-${type}`)}
          data-selected={open || undefined}
          data-dragging={drag.dragging || undefined}
          style={{ "--marker-scale": scale, rotate: `${rotation}deg`, opacity } as CSSProperties}
        >
          <button
            ref={body}
            type="button"
            className="marker-body"
            aria-label={label}
            aria-haspopup="dialog"
            aria-expanded={open}
            tabIndex={interactive ? 0 : -1}
            {...drag.handlers}
            onClick={(event) => {
              if (drag.consumeDrag() || !interactive) return;
              select();
              if (event.detail === 0) useFocusRequest.getState().request(id);
              else event.currentTarget.focus({ preventScroll: true });
            }}
            onDoubleClick={() => {
              if (interactive) useFocusRequest.getState().request(id);
            }}
            onKeyDown={(event) => {
              drag.nudge(event);
            }}
          >
            {children}
          </button>
          {open && !drag.dragging && (
            <span
              aria-hidden
              className="marker-turn"
              title="Drag to rotate, hold Shift for 5° steps"
              data-active={turning || undefined}
              onPointerDown={onTurnStart}
              onPointerMove={onTurnMove}
              onPointerUp={onTurnEnd}
              onPointerCancel={onTurnEnd}
            >
              {turning && (
                <span className="marker-readout" style={{ rotate: `${-rotation}deg` }}>
                  {rotation}°
                </span>
              )}
            </span>
          )}
        </div>,
        element,
      )}
      {open && attached && (
        <MarkerPopover
          map={map}
          markerId={id}
          markerElement={element}
          label={popoverLabel}
          hidden={drag.dragging || turning}
          onClose={close}
        >
          {renderEditor()}
        </MarkerPopover>
      )}
    </>
  );
}
