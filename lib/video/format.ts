import type { VideoCodec } from "mediabunny";

/** The map behind a video is always this large in CSS pixels, so it looks as on a laptop. */
export const FILM_STAGE = { width: 1280, height: 720 } as const;

export function canMakeVideos(): boolean {
  return typeof window !== "undefined" && "VideoEncoder" in window && "VideoFrame" in window;
}

/** Something went wrong that people can read about as it is. */
export class VideoError extends Error {}

export type VideoQuality = "1080p" | "720p";
export type VideoFps = 30 | 60;

export interface VideoOptions {
  quality: VideoQuality;
  fps: VideoFps;
}

export interface VideoPlan {
  width: number;
  height: number;
  fps: VideoFps;
  bitrate: number;
  codec: VideoCodec;
  /** Exact profile and level, where the choice matters. */
  codecString?: string;
}

/**
 * Every one of them 16:9, best first. Encoders in phones often take nothing but multiples
 * of 16, which 1080 is not: 1792 x 1008 is the closest size below it that is.
 */
const SIZES: Record<VideoQuality, readonly (readonly [width: number, height: number])[]> = {
  "1080p": [
    [1920, 1080],
    [1792, 1008],
    [1280, 720],
  ],
  "720p": [[1280, 720]],
};

/** Bits per second. Satellite imagery is all fine detail, and it is always moving. */
const BITRATE: Record<VideoQuality, Record<VideoFps, number>> = {
  "1080p": { 30: 11_000_000, 60: 16_000_000 },
  "720p": { 30: 6_000_000, 60: 9_000_000 },
};

/** H.264 High, Main and Baseline. The level is what a decoder needs to keep up. */
const AVC_PROFILES = ["6400", "4d00", "42e0"] as const;
const AVC_LEVEL: Record<VideoFps, string> = { 30: "28", 60: "2a" };

/**
 * What to try, best first. H.264 at any size comes before the newer formats: every phone,
 * editor and website opens it.
 */
export function videoPlans({ quality, fps }: VideoOptions): VideoPlan[] {
  const sized = SIZES[quality].map(([width, height]) => ({
    width,
    height,
    fps,
    bitrate: BITRATE[height > 720 ? "1080p" : "720p"][fps],
  }));
  const avc = sized.flatMap((size) =>
    AVC_PROFILES.map((profile): VideoPlan => ({
      ...size,
      codec: "avc",
      codecString: `avc1.${profile}${AVC_LEVEL[fps]}`,
    })),
  );
  const newer = (["vp9", "av1", "hevc"] as const).flatMap((codec) =>
    sized.map((size): VideoPlan => ({ ...size, codec })),
  );
  return [...avc, ...newer];
}

/** "Germany vs France" -> a name that every system accepts for a file. */
export function videoFileName(title: string): string {
  const safe = title
    .replace(/[\\/:*?"<>|\p{Cc}]+/gu, " ")
    .replace(/\s+/g, " ")
    .slice(0, 80)
    .replace(/^[. ]+|[. ]+$/g, "");
  return `${safe || "Battle"}.mp4`;
}

export function formatFileSize(bytes: number): string {
  const megabytes = bytes / 1_000_000;
  return megabytes < 10 ? `${megabytes.toFixed(1)} MB` : `${Math.round(megabytes)} MB`;
}

/** "40 s", "2 min": as exact as a guess deserves. */
export function formatTimeLeft(seconds: number): string {
  if (seconds < 10) return "a few seconds";
  if (seconds < 90) return `about ${Math.ceil(seconds / 5) * 5} s`;
  return `about ${Math.round(seconds / 60)} min`;
}
