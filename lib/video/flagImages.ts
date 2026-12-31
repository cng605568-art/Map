import { flagUrl } from "@/lib/utils";
import type { Flag } from "@/types/war";

/* Pictures that may be drawn on a canvas and read back from it. */

const LOAD_LIMIT_MS = 8000;

export async function decode(url: string): Promise<HTMLImageElement> {
  const image = new Image();
  // Without the owner's permission to read it, a picture would lock the whole video.
  image.crossOrigin = "anonymous";
  image.src = url;
  let timer = 0;
  const limit = new Promise<never>((_, reject) => {
    timer = window.setTimeout(() => reject(new Error("Too slow.")), LOAD_LIMIT_MS);
  });
  try {
    await Promise.race([image.decode(), limit]);
    return image;
  } finally {
    window.clearTimeout(timer);
  }
}

/** A drawing without a size of its own has none on a canvas either. */
export function svgUrl(markup: string, width: number, height: number): string {
  const sized = markup
    .replace(/^[^]*?<svg/, "<svg")
    .replace(/<svg([^>]*)>/, (_, attributes: string) => {
      const rest = attributes.replace(/\s(?:width|height|class|xmlns)="[^"]*"/g, "");
      return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"${rest}>`;
    });
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(sized)}`;
}

export async function loadFlag(
  flag: Flag,
  width: 160 | 320 = 160,
): Promise<HTMLImageElement | null> {
  const url = flagUrl(flag, width);
  if (!url) return null;
  try {
    return await decode(url);
  } catch {
    if (flag.src || !flag.code) return null;
  }
  try {
    // A second source, for when the first does not let its pictures be read.
    const spare = `https://cdn.jsdelivr.net/npm/flag-icons@7.9.0/flags/4x3/${flag.code}.svg`;
    const response = await fetch(spare, { signal: AbortSignal.timeout(LOAD_LIMIT_MS) });
    if (!response.ok) return null;
    return await decode(svgUrl(await response.text(), 320, 240));
  } catch {
    // The colour of the side stands in for it, as on the page.
    return null;
  }
}
