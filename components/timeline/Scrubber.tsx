import { useLayoutEffect, useRef, type KeyboardEvent, type PointerEvent } from "react";
import {
  playback,
  positionToTime,
  timelineDuration,
  timeToPosition,
} from "@/lib/playbackEngine";
import { clamp, cx } from "@/lib/utils";
import { useWarStore, type WarStore } from "@/store/warStore";
import { formatTime } from "./timelineState";

/** Close enough to a keyframe to land exactly on it. */
const SNAP_PX = 7;
const STEP_MS = 100;
const STEP_LARGE_MS = 1000;

function snapToKeyframe(position: number, trackWidth: number): number {
  const { keyframes } = useWarStore.getState();
  const total = timelineDuration(keyframes);
  if (total === 0) return position;
  const nearest = Math.round(position);
  const distance = Math.abs(
    positionToTime(keyframes, position) - positionToTime(keyframes, nearest),
  );
  return (distance / total) * trackWidth <= SNAP_PX ? nearest : position;
}

interface ScrubberProps {
  className?: string;
}

/** The whole time-lapse on one line, with keyframes spaced by time. */
export function Scrubber({ className }: ScrubberProps) {
  const keyframes = useWarStore((s) => s.keyframes);
  const activeId = useWarStore((s) => s.activeKeyframeId);
  const sliderRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const total = timelineDuration(keyframes);
  const disabled = total === 0;

  /* The playhead moves every frame, so it bypasses React. */
  useLayoutEffect(() => {
    const slider = sliderRef.current;
    if (!slider) return;
    let time = -1;
    let label = "";
    const update = (s: WarStore) => {
      const now = positionToTime(s.keyframes, s.playback.position);
      const duration = timelineDuration(s.keyframes);
      if (now !== time) {
        time = now;
        slider.style.setProperty("--at", duration > 0 ? String((now / duration) * 100) : "0");
        slider.setAttribute("aria-valuenow", (now / 1000).toFixed(1));
      }
      slider.setAttribute("aria-valuemax", (duration / 1000).toFixed(1));
      const text = `${s.scene.date}, ${formatTime(now)}`;
      // Announcing every frame of playback would be noise.
      if (text !== label && s.playback.status !== "playing") {
        label = text;
        slider.setAttribute("aria-valuetext", text);
      }
    };
    update(useWarStore.getState());
    return useWarStore.subscribe((state, previous) => {
      if (
        state.playback !== previous.playback ||
        state.keyframes !== previous.keyframes ||
        state.scene.date !== previous.scene.date
      ) {
        if (state.keyframes !== previous.keyframes) time = -1;
        update(state);
      }
    });
  }, []);

  const seekTo = (event: PointerEvent<HTMLDivElement>) => {
    const track = trackRef.current?.getBoundingClientRect();
    if (!track || track.width === 0) return;
    const fraction = clamp((event.clientX - track.left) / track.width, 0, 1);
    const frames = useWarStore.getState().keyframes;
    const position = timeToPosition(frames, fraction * timelineDuration(frames));
    playback.seek(snapToKeyframe(position, track.width));
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const { keyframes: frames, playback: now } = useWarStore.getState();
    const nudge = (direction: -1 | 1) => {
      const step = event.shiftKey ? STEP_LARGE_MS : STEP_MS;
      const time = positionToTime(frames, now.position) + direction * step;
      playback.seek(timeToPosition(frames, time));
    };
    const actions: Record<string, () => void> = {
      ArrowLeft: () => nudge(-1),
      ArrowDown: () => nudge(-1),
      ArrowRight: () => nudge(1),
      ArrowUp: () => nudge(1),
      PageDown: () => playback.previous(),
      PageUp: () => playback.next(),
      Home: () => playback.seek(0),
      End: () => playback.seek(frames.length - 1),
    };
    const action = actions[event.key];
    if (!action) return;
    event.preventDefault();
    action();
  };

  return (
    <div
      ref={sliderRef}
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label="Playhead"
      aria-disabled={disabled}
      aria-valuemin={0}
      className={cx("scrubber", className)}
      data-disabled={disabled || undefined}
      onKeyDown={disabled ? undefined : onKeyDown}
      onPointerDown={(event) => {
        if (disabled || event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        playback.pause();
        seekTo(event);
      }}
      onPointerMove={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) seekTo(event);
      }}
    >
      <div ref={trackRef} className="scrubber__track">
        <span className="scrubber__fill" />
        {!disabled &&
          keyframes.map((keyframe, i) => (
            <span
              key={keyframe.id}
              className="scrubber__key"
              data-active={keyframe.id === activeId || undefined}
              style={{ left: `${(positionToTime(keyframes, i) / total) * 100}%` }}
            />
          ))}
        {!disabled && <span className="scrubber__head" />}
      </div>
    </div>
  );
}
