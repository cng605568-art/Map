"use client";

import { ChevronDown, ChevronUp, Plus } from "lucide-react";
import { useEffect, type MouseEvent } from "react";
import { Button } from "@/components/ui/Button";
import { IconButton } from "@/components/ui/IconButton";
import { playback } from "@/lib/playbackEngine";
import { useWarStore } from "@/store/warStore";
import { KeyframeStrip } from "./KeyframeStrip";
import { KeyframeTools } from "./KeyframeTools";
import { Scrubber } from "./Scrubber";
import "./timeline.css";
import { captureKeyframe, useDockLayout } from "./timelineState";
import { LoopAndSpeed, MorphNote, TimeReadout, TransportButtons } from "./Transport";

/**
 * Clicking a transport button should not take keyboard focus away from the map,
 * and Space must never press the last clicked button again. Fields still focus.
 */
function keepFocus(event: MouseEvent<HTMLElement>): void {
  if ((event.target as Element).closest("input")) return;
  event.preventDefault();
  // Cancelling the press also cancels the blur that commits an open field.
  if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur();
}

function CaptureButton() {
  const painting = useWarStore((s) => s.isPainting);
  return (
    <Button
      variant="accent"
      icon={<Plus size={16} aria-hidden />}
      title="Capture keyframe (K)"
      aria-keyshortcuts="K"
      disabled={painting}
      aria-label="Capture keyframe"
      onClick={captureKeyframe}
    >
      <span>
        Capture<span className="max-[420px]:hidden"> keyframe</span>
      </span>
    </Button>
  );
}

export function TimelineDock() {
  const { narrow, collapsed, setCollapsed } = useDockLayout();
  const hasKeyframes = useWarStore((s) => s.keyframes.length > 0);

  // Playback itself goes on without the dock, so cinema mode can hide it.
  useEffect(() => playback.watch(), []);

  const inlineScrubber = collapsed && !narrow;
  return (
    <section
      aria-label="Timeline"
      className="timeline"
      data-collapsed={collapsed || undefined}
      onMouseDown={keepFocus}
    >
      {narrow && <Scrubber />}
      <div className="timeline__bar">
        <TransportButtons />
        {!narrow && <LoopAndSpeed />}
        <TimeReadout showTotal={!narrow} />
        {inlineScrubber && <Scrubber className="flex-1" />}
        <div className="timeline__end">
          {!narrow && <MorphNote />}
          {!narrow && !collapsed && <KeyframeTools />}
          <CaptureButton />
          <IconButton
            label={collapsed ? "Show keyframes" : "Hide keyframes"}
            aria-expanded={!collapsed}
            onClick={() => setCollapsed(!collapsed)}
          >
            {collapsed ? <ChevronUp size={17} aria-hidden /> : <ChevronDown size={17} aria-hidden />}
          </IconButton>
        </div>
      </div>
      {!collapsed && (
        <>
          {!narrow && <Scrubber />}
          <KeyframeStrip />
          {narrow && hasKeyframes && (
            <div className="timeline__bar timeline__bar--tools">
              <LoopAndSpeed />
              <div className="timeline__end">
                <KeyframeTools compact />
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
