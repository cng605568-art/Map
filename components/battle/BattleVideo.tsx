"use client";

import { Clapperboard, Download } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Segmented } from "@/components/ui/Segmented";
import {
  canMakeVideos,
  formatFileSize,
  formatTimeLeft,
  type VideoFps,
  type VideoOptions,
  type VideoQuality,
} from "@/lib/video/format";
import type { Progress } from "@/lib/video/record";
import { type BattleVideo, useBattleStore } from "@/store/battleStore";
import { cancelVideo, createVideo } from "./battleActions";

const QUALITIES: readonly { value: VideoQuality; label: string }[] = [
  { value: "1080p", label: "1080p" },
  { value: "720p", label: "720p" },
];
const RATES: readonly { value: VideoFps; label: string; title: string }[] = [
  { value: 60, label: "60 fps", title: "Smoothest. Takes twice as long to make." },
  { value: 30, label: "30 fps", title: "Quicker to make" },
];

export function VideoChoices() {
  const options = useBattleStore((s) => s.videoOptions);
  const choose = (change: Partial<VideoOptions>) =>
    useBattleStore.setState({ videoOptions: { ...options, ...change } });
  return (
    <div className="grid grid-cols-2 gap-2">
      <Segmented
        label="Video size"
        value={options.quality}
        options={QUALITIES}
        onChange={(quality) => choose({ quality })}
        className="w-full"
      />
      <Segmented
        label="Frames per second"
        value={options.fps}
        options={RATES}
        onChange={(fps) => choose({ fps })}
        className="w-full"
      />
    </div>
  );
}

export function BattleFilming() {
  const progress = useBattleStore((s) => s.progress);
  return <Filming progress={progress} onCancel={cancelVideo} />;
}

/** How far a video has got, in either mode. */
export function Filming({ progress, onCancel }: { progress: Progress | null; onCancel(): void }) {
  const percent = Math.floor((progress?.share ?? 0) * 100);
  const left = progress?.secondsLeft ?? null;
  return (
    <>
      <div className="battle-body battle-wait">
        <p className="text-sm font-medium" id="filming">
          Creating your video
        </p>
        <div
          role="progressbar"
          aria-labelledby="filming"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          className="film-progress"
        >
          <span style={{ width: `${percent}%` }} />
        </div>
        <p className="text-[13px] text-chrome-300 tabular-nums">
          {percent === 0 && left === null
            ? "Getting ready"
            : `${percent}%${left === null ? "" : `, ${formatTimeLeft(left)} left`}`}
        </p>
        <p className="mt-1 max-w-64 text-[13px] leading-relaxed text-pretty text-chrome-400">
          Keep this page open. The finished video plays smoothly, however fast it is made.
        </p>
      </div>
      <div className="battle-footer">
        <Button className="flex-1" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </>
  );
}

export function Finished({ video, label }: { video: BattleVideo; label: string }) {
  const { width, height, options, seconds, bytes } = video;
  return (
    <>
      {/* Nobody speaks in it: the only sound is that of the fights. Nothing to caption. */}
      <video
        key={video.url}
        src={video.url}
        poster={video.poster}
        controls
        playsInline
        preload="metadata"
        aria-label={label}
        className="film-result"
      />
      <p className="text-xs text-chrome-400 tabular-nums">
        {`MP4, ${width} × ${height}, ${options.fps} fps, ${Math.round(seconds)} s, ${formatFileSize(bytes)}`}
      </p>
    </>
  );
}

/** In the bar at the lower edge, where it is in view however small the screen is. */
export function VideoDownload({ video }: { video: BattleVideo }) {
  return (
    <a href={video.url} download={video.fileName} className="film-download">
      <Download size={16} aria-hidden />
      Download video
    </a>
  );
}

/** Offers to make a video of the battle, and then has it to watch. */
export function VideoCard() {
  const video = useBattleStore((s) => s.video);
  const error = useBattleStore((s) => s.videoError);
  const options = useBattleStore((s) => s.videoOptions);
  if (!canMakeVideos()) return null;
  const isUpToDate =
    video?.options.quality === options.quality && video.options.fps === options.fps;
  return (
    <section aria-label="Video" className="film-card">
      {video && <Finished video={video} label="Video of the battle" />}
      {error && (
        <p role="alert" className="battle-error">
          {error}
        </p>
      )}
      <VideoChoices />
      {!isUpToDate && (
        <Button
          variant={video ? "solid" : "accent"}
          icon={<Clapperboard size={15} aria-hidden />}
          onClick={() => void createVideo()}
        >
          {video ? "Create it again" : "Create 16:9 video"}
        </Button>
      )}
    </section>
  );
}
