import { useRef, useState } from "react";
import { useWarStore } from "@/store/warStore";
import { formatSeconds } from "./timelineState";

interface TransitionFieldProps {
  keyframeId: string;
  /** 1-based, for the label. */
  number: number;
  transitionMs: number;
}

/** "2.5", "2,5", "2.5s" and "800ms" all work. */
function parseSeconds(text: string): number | null {
  const match = /^(\d*[.,]?\d+)\s*(ms|s)?$/i.exec(text.trim());
  const value = Number(match?.[1]?.replace(",", "."));
  if (!match || !Number.isFinite(value) || value <= 0) return null;
  return match[2]?.toLowerCase() === "ms" ? value : value * 1000;
}

/** The time to the next keyframe, editable in place like a transition between two clips. */
export function TransitionField({ keyframeId, number, transitionMs }: TransitionFieldProps) {
  const setTransition = useWarStore((s) => s.setKeyframeTransition);
  const [draft, setDraft] = useState<string | null>(null);
  const discard = useRef(false);

  const commit = () => {
    const ms = draft === null || discard.current ? null : parseSeconds(draft);
    discard.current = false;
    setDraft(null);
    if (ms !== null) setTransition(keyframeId, ms);
  };

  return (
    <span className="kf-gap">
      <input
        type="text"
        inputMode="decimal"
        aria-label={`Seconds from keyframe ${number} to keyframe ${number + 1}`}
        title="Time to the next keyframe"
        value={draft ?? `${formatSeconds(transitionMs)}s`}
        className="kf-gap__field"
        onFocus={(event) => {
          setDraft(formatSeconds(transitionMs));
          const field = event.currentTarget;
          // The text changes with the draft, so select once it has.
          requestAnimationFrame(() => {
            // Fast tabbing may have moved on; selecting would pull focus back.
            if (document.activeElement === field) field.select();
          });
        }}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
          if (event.key === "Escape") {
            discard.current = true;
            event.currentTarget.blur();
          }
          if (event.key === "ArrowUp" || event.key === "ArrowDown") {
            event.preventDefault();
            const step = (event.key === "ArrowUp" ? 1 : -1) * (event.shiftKey ? 1000 : 100);
            setTransition(keyframeId, transitionMs + step);
            const next = useWarStore.getState().keyframes.find((k) => k.id === keyframeId);
            if (next) setDraft(formatSeconds(next.transitionMs));
          }
        }}
      />
    </span>
  );
}
