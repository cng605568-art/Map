import type { Flag } from "@/types/war";

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

let counter = 0;

/** Unique within and across sessions; never called during render. */
export function createId(prefix: string): string {
  counter += 1;
  return `${prefix}-${Date.now().toString(36)}-${counter.toString(36)}`;
}

const integerFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

/** 1648118 -> "1,648,118" */
export function formatCount(value: number): string {
  return integerFormat.format(Math.max(0, Math.round(value)));
}

/** Accepts "1,648,118", "1.6m", "250k", " 42 ". Returns null when it is not a count. */
export function parseCount(text: string): number | null {
  const cleaned = text.trim().toLowerCase().replace(/[,\s_]/g, "");
  const match = /^(\d+(?:\.\d+)?)([kmb])?$/.exec(cleaned);
  if (!match) return null;
  const base = Number(match[1]);
  const unit = match[2] === "k" ? 1e3 : match[2] === "m" ? 1e6 : match[2] === "b" ? 1e9 : 1;
  const result = Math.round(base * unit);
  return Number.isFinite(result) ? Math.min(result, Number.MAX_SAFE_INTEGER) : null;
}

/** Resolves a flag to an image URL, or null when it has neither code nor image. */
export function flagUrl(flag: Flag, width: 80 | 160 | 320 = 160): string | null {
  if (flag.src) return flag.src;
  if (flag.code) return `https://flagcdn.com/w${width}/${flag.code}.png`;
  return null;
}

export function isHexColor(value: string): boolean {
  return /^#[0-9a-f]{6}$/i.test(value);
}

/** Mixes a hex colour towards white; used to derive a glowing border from a fill. */
export function lighten(hex: string, amount: number): string {
  const n = Number.parseInt(hex.slice(1), 16);
  const mix = (channel: number) => Math.round(channel + (255 - channel) * clamp(amount, 0, 1));
  const r = mix((n >> 16) & 255);
  const g = mix((n >> 8) & 255);
  const b = mix(n & 255);
  return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
}
