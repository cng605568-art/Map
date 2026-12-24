/**
 * Turns a dropped, pasted or chosen picture into a small data URL that can live
 * in the project file. Re-encoding also bakes in EXIF orientation and drops
 * metadata such as GPS positions.
 */

const MAX_FILE_BYTES = 60 * 1024 * 1024;
const JPEG_QUALITY = 0.85;
const RASTER_EXTENSION = /\.(jpe?g|jfif|png|webp|gif|avif|bmp|ico|heic|heif|tiff?)$/i;
const SVG_EXTENSION = /\.svg$/i;

function displayName(file: File): string {
  return file.name ? `"${file.name}"` : "That file";
}

function unreadable(file: File): Error {
  return new Error(`${displayName(file)} could not be read. Save it as a JPG or PNG and try again.`);
}

function isSvg(file: File): boolean {
  return file.type === "image/svg+xml" || (!file.type && SVG_EXTENSION.test(file.name));
}

function isRaster(file: File): boolean {
  return file.type.startsWith("image/") || (!file.type && RASTER_EXTENSION.test(file.name));
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("The image could not be decoded."));
    image.src = src;
  });
}

function createCanvas(width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("This browser could not prepare the picture. Try again.");
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  return { canvas, context };
}

/** Never enlarges, and keeps very tall pictures in check as well. */
function fitScale(width: number, height: number, maxWidth: number): number {
  return Math.min(1, maxWidth / width, (maxWidth * 2) / height);
}

function hasTransparency(canvas: HTMLCanvasElement, context: CanvasRenderingContext2D): boolean {
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  for (let i = 3; i < data.length; i += 4) {
    if ((data[i] ?? 255) < 255) return true;
  }
  return false;
}

/** SVG length attribute in pixels; percentages and exotic units count as missing. */
function svgLength(value: string | null): number | null {
  const match = /^\s*(\d*\.?\d+)\s*(px)?\s*$/.exec(value ?? "");
  const length = match ? Number(match[1]) : 0;
  return length > 0 ? length : null;
}

/**
 * Rasterises an SVG. Loading it through <img> means its scripts never run and it
 * cannot fetch anything; only the resulting pixels are kept.
 */
async function rasterizeSvg(file: File, maxWidth: number): Promise<string> {
  const root = new DOMParser().parseFromString(await file.text(), "image/svg+xml").documentElement;
  if (root.localName !== "svg") throw unreadable(file);

  const viewBox = (root.getAttribute("viewBox") ?? "")
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  const [, , boxWidth = 0, boxHeight = 0] = viewBox;
  const width = svgLength(root.getAttribute("width")) ?? (boxWidth > 0 ? boxWidth : 300);
  const height = svgLength(root.getAttribute("height")) ?? (boxHeight > 0 ? boxHeight : 200);
  if (!root.hasAttribute("viewBox")) root.setAttribute("viewBox", `0 0 ${width} ${height}`);

  // Vector art is rendered at full target size, whatever size it claims to be.
  const scale = Math.min(maxWidth / width, (maxWidth * 2) / height);
  const { canvas, context } = createCanvas(width * scale, height * scale);
  root.setAttribute("width", String(canvas.width));
  root.setAttribute("height", String(canvas.height));

  const markup = new XMLSerializer().serializeToString(root);
  const image = await loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/png");
}

/** Decodes with EXIF orientation applied. The <img> path covers formats the first one refuses. */
async function drawRaster(file: File, maxWidth: number) {
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    bitmap = null;
  }
  if (bitmap) {
    try {
      const scale = fitScale(bitmap.width, bitmap.height, maxWidth);
      const target = createCanvas(bitmap.width * scale, bitmap.height * scale);
      target.context.drawImage(bitmap, 0, 0, target.canvas.width, target.canvas.height);
      return target;
    } finally {
      bitmap.close();
    }
  }

  const url = URL.createObjectURL(file);
  try {
    const image = await loadImage(url);
    if (!image.naturalWidth || !image.naturalHeight) throw unreadable(file);
    const scale = fitScale(image.naturalWidth, image.naturalHeight, maxWidth);
    const target = createCanvas(image.naturalWidth * scale, image.naturalHeight * scale);
    target.context.drawImage(image, 0, 0, target.canvas.width, target.canvas.height);
    return target;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Rejects with a message that can be shown to the user as it is. */
export async function imageFileToDataUrl(file: File, maxWidth = 960): Promise<string> {
  const svg = isSvg(file);
  if (!svg && !isRaster(file)) {
    throw new Error(`${displayName(file)} is not a picture. Use a JPG, PNG, WebP, GIF or SVG.`);
  }
  if (file.size === 0) throw new Error(`${displayName(file)} is empty.`);
  if (file.size > MAX_FILE_BYTES) {
    throw new Error(`${displayName(file)} is over 60 MB. Use a smaller picture.`);
  }

  if (svg) {
    try {
      return await rasterizeSvg(file, maxWidth);
    } catch {
      throw unreadable(file);
    }
  }

  let target: Awaited<ReturnType<typeof drawRaster>>;
  try {
    target = await drawRaster(file, maxWidth);
  } catch {
    throw unreadable(file);
  }
  const { canvas, context } = target;
  const jpeg = () => canvas.toDataURL("image/jpeg", JPEG_QUALITY);
  if (file.type === "image/jpeg") return jpeg();
  const png = canvas.toDataURL("image/png");
  if (hasTransparency(canvas, context)) return png;
  // Flat artwork such as flags is both sharper and smaller as PNG; photos are not.
  const compact = jpeg();
  return png.length <= compact.length ? png : compact;
}

/** Whether pasted text can be used as an image source: http(s) or an inline image. */
export function isLikelyImageUrl(text: string): boolean {
  const value = text.trim();
  if (/^data:image\/[a-z0-9.+-]+[;,]/i.test(value)) return true;
  if (/\s/.test(value)) return false;
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") && url.hostname !== "";
  } catch {
    return false;
  }
}
