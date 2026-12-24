import { lighten } from "@/lib/utils";

/** Focus rings, switches and the playhead are graphics, for which 3:1 is the accepted floor. */
const MIN_CONTRAST = 3;
/** Relative luminance of --color-chrome-800, the lightest surface the accent is drawn on. */
const SURFACE_LUMINANCE = 0.0135;
const LIGHTEN_STEP = 0.1;

function luminance(hex: string): number {
  const channel = (at: number) => {
    const value = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

/**
 * The accent for a faction's border colour: the colour itself, or a lighter tint
 * of it when somebody picked one that would vanish against the dark panels.
 */
export function accentFor(border: string): string {
  let accent = border;
  for (let amount = LIGHTEN_STEP; amount < 1; amount += LIGHTEN_STEP) {
    if ((luminance(accent) + 0.05) / (SURFACE_LUMINANCE + 0.05) >= MIN_CONTRAST) break;
    accent = lighten(border, amount);
  }
  return accent;
}
