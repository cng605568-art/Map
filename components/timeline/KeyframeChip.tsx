import { memo, type KeyboardEvent, type PointerEvent } from "react";
import type { Keyframe } from "@/types/war";
import { KeyframeThumb } from "./KeyframeThumb";

interface KeyframeChipProps {
  keyframe: Keyframe;
  index: number;
  active: boolean;
  /** The live scene no longer matches this keyframe. */
  modified: boolean;
  onOpen(id: string): void;
  onKeyDown(event: KeyboardEvent<HTMLButtonElement>, id: string): void;
  onPointerDown(event: PointerEvent<HTMLButtonElement>, id: string): void;
}

export const KeyframeChip = memo(function KeyframeChip({
  keyframe,
  index,
  active,
  modified,
  onOpen,
  onKeyDown,
  onPointerDown,
}: KeyframeChipProps) {
  const { id, scene, camera } = keyframe;
  return (
    <button
      type="button"
      aria-label={`Keyframe ${index + 1}, ${scene.date}${modified ? ", modified" : ""}`}
      aria-current={active || undefined}
      title="Click to open, drag to reorder"
      className="kf-chip"
      onClick={() => onOpen(id)}
      onKeyDown={(event) => onKeyDown(event, id)}
      onPointerDown={(event) => onPointerDown(event, id)}
    >
      <KeyframeThumb territories={scene.territories} camera={camera} />
      {modified && <span className="kf-chip__modified" title="Changed since it was captured" />}
      <span className="kf-chip__caption">
        <span className="kf-chip__number">{index + 1}</span>
        <span className="truncate">{scene.date}</span>
      </span>
    </button>
  );
});
