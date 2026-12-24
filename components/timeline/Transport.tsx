import { Pause, Play, Repeat, SkipBack, SkipForward } from "lucide-react";
import { useStore } from "zustand";
import { IconButton } from "@/components/ui/IconButton";
import { Segmented } from "@/components/ui/Segmented";
import { PLAYBACK_SPEEDS } from "@/lib/constants";
import { morphStatus, playback, positionToTime, timelineDuration } from "@/lib/playbackEngine";
import { useWarStore } from "@/store/warStore";
import type { PlaybackSpeed } from "@/types/war";
import { formatTime } from "./timelineState";

const SPEEDS: readonly { value: PlaybackSpeed; label: string }[] = PLAYBACK_SPEEDS.map(
  (value) => ({ value, label: `${value}x` }),
);

export function TransportButtons() {
  const playing = useWarStore((s) => s.playback.status === "playing");
  const count = useWarStore((s) => s.keyframes.length);
  return (
    <div role="group" aria-label="Playback" className="flex items-center gap-0.5">
      <IconButton
        label="Previous keyframe"
        shortcut=","
        disabled={count === 0}
        onClick={playback.previous}
      >
        <SkipBack size={16} aria-hidden />
      </IconButton>
      <IconButton
        label={playing ? "Pause" : "Play"}
        shortcut="Space"
        disabled={count < 2}
        className="w-10! bg-chrome-800"
        onClick={playback.toggle}
      >
        {playing ? (
          <Pause size={16} fill="currentColor" aria-hidden />
        ) : (
          <Play size={16} fill="currentColor" aria-hidden />
        )}
      </IconButton>
      <IconButton
        label="Next keyframe"
        shortcut="."
        disabled={count === 0}
        onClick={playback.next}
      >
        <SkipForward size={16} aria-hidden />
      </IconButton>
    </div>
  );
}

export function LoopAndSpeed() {
  const loop = useWarStore((s) => s.playback.loop);
  const speed = useWarStore((s) => s.playback.speed);
  const setPlayback = useWarStore((s) => s.setPlayback);
  return (
    <div className="flex items-center gap-1.5">
      <IconButton label="Loop" active={loop} onClick={() => setPlayback({ loop: !loop })}>
        <Repeat size={15} aria-hidden />
      </IconButton>
      <Segmented
        label="Playback speed"
        value={speed}
        options={SPEEDS}
        onChange={(next) => setPlayback({ speed: next })}
      />
    </div>
  );
}

/** Times are at 1x, so they do not jump when the speed changes. */
export function TimeReadout({ showTotal }: { showTotal: boolean }) {
  // Selecting the text itself limits re-renders to ten a second.
  const now = useWarStore((s) => formatTime(positionToTime(s.keyframes, s.playback.position)));
  const total = useWarStore((s) => formatTime(timelineDuration(s.keyframes)));
  return (
    <p className="text-[13px] whitespace-nowrap tabular-nums">
      <span className="text-chrome-100">{now}</span>
      {showTotal && <span className="text-chrome-400"> / {total}</span>}
    </p>
  );
}

export function MorphNote() {
  const { busy, ready, total } = useStore(morphStatus);
  if (!busy) return null;
  return (
    <p role="status" className="morph-note">
      Preparing fronts, {ready} of {total}
    </p>
  );
}
