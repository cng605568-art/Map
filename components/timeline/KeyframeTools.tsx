import { ArrowLeft, ArrowRight, Copy, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { IconButton } from "@/components/ui/IconButton";
import { useWarStore, type WarStore } from "@/store/warStore";
import {
  deleteKeyframe,
  nudgeKeyframe,
  selectOpenIndex,
  selectSceneChanged,
  selectViewChanged,
  useSettled,
} from "./timelineState";

/** Longer than the camera takes to reach a keyframe that was just opened. */
const VIEW_SETTLE_MS = 900;

function selectGap(s: WarStore): number | null {
  const { status, position } = s.playback;
  return status === "paused" && !Number.isInteger(position) ? Math.floor(position) : null;
}

interface KeyframeToolsProps {
  /** Leaves out the text that the strip already shows, to fit a phone. */
  compact?: boolean;
}

/** What can be done with the open keyframe. */
export function KeyframeTools({ compact }: KeyframeToolsProps) {
  const index = useWarStore(selectOpenIndex);
  const id = useWarStore((s) => s.keyframes[selectOpenIndex(s)]?.id);
  const count = useWarStore((s) => s.keyframes.length);
  const gap = useWarStore(selectGap);
  const sceneChanged = useWarStore(selectSceneChanged);
  const viewChanged = useSettled(useWarStore(selectViewChanged), VIEW_SETTLE_MS);
  const updateKeyframe = useWarStore((s) => s.updateKeyframe);
  const duplicateKeyframe = useWarStore((s) => s.duplicateKeyframe);

  const divider = !compact && <span aria-hidden className="mx-1.5 h-5 w-px bg-white/12" />;
  if (gap !== null) {
    return (
      <div className="flex items-center">
        <p className="mr-2 text-[13px] whitespace-nowrap text-chrome-400 tabular-nums">
          Between {gap + 1} and {gap + 2}
        </p>
        {divider}
      </div>
    );
  }
  if (id === undefined) return null;

  const changed = sceneChanged || viewChanged;
  return (
    <div role="group" aria-label={`Keyframe ${index + 1}`} className="flex items-center gap-1">
      {!compact && (
        <p className="mr-2 flex items-center gap-2 text-[13px] whitespace-nowrap tabular-nums">
          {changed && (
            <span className="text-chrome-400">{sceneChanged ? "Modified" : "New view"}</span>
          )}
          <span className="text-chrome-100">Keyframe {index + 1}</span>
        </p>
      )}
      <Button
        disabled={!changed}
        title={
          changed
            ? `Save the current map and view to keyframe ${index + 1}`
            : "Nothing has changed since this keyframe was saved"
        }
        onClick={() => updateKeyframe(id)}
      >
        Update
      </Button>
      {/* Touch swipes the strip instead of dragging chips, so it gets buttons. */}
      <span className="hidden items-center gap-1 pointer-coarse:flex">
        <IconButton
          label="Move earlier"
          disabled={index === 0}
          onClick={() => nudgeKeyframe(id, -1)}
        >
          <ArrowLeft size={16} aria-hidden />
        </IconButton>
        <IconButton
          label="Move later"
          disabled={index === count - 1}
          onClick={() => nudgeKeyframe(id, 1)}
        >
          <ArrowRight size={16} aria-hidden />
        </IconButton>
      </span>
      <IconButton label="Duplicate keyframe" onClick={() => duplicateKeyframe(id)}>
        <Copy size={15} aria-hidden />
      </IconButton>
      <IconButton label="Delete keyframe" onClick={() => deleteKeyframe(id)}>
        <Trash2 size={15} aria-hidden />
      </IconButton>
      {divider}
    </div>
  );
}
