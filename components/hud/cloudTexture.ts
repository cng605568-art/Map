/**
 * A tileable layer of broken cloud, drawn once from gradient noise and then only
 * ever moved around by the compositor.
 */

/** Texels per tile edge. Clouds are soft, so this stretches well to ~2000 px. */
export const CLOUD_TILE_SIZE = 768;

/** Opacity of the thickest cloud and of the shadow it drops on the ground. */
const CLOUD_ALPHA = 0.28;
const SHADOW_ALPHA = 0.16;
/** Shadow offset in texels: sun in the upper left, as on the satellite imagery. */
const SHADOW_X = 9;
const SHADOW_Y = 11;
/** Work per slice, so generating the texture never holds up a frame for long. */
const SLICE_MS = 6;

function smoothstep(low: number, high: number, value: number): number {
  const t = Math.min(1, Math.max(0, (value - low) / (high - low)));
  return t * t * (3 - 2 * t);
}

/** Mulberry32: the same sky every time, so two takes of a clip match. */
function createRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Noise = (x: number, y: number, periodX: number, periodY: number) => number;

/** 2D gradient noise that repeats every `periodX` by `periodY` cells, roughly -1..1. */
function createNoise(seed: number): Noise {
  const random = createRandom(seed);
  const permutation = new Uint8Array(512);
  const order = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [order[i], order[j]] = [order[j] ?? 0, order[i] ?? 0];
  }
  for (let i = 0; i < 512; i++) permutation[i] = order[i & 255] ?? 0;

  const gradientX = new Float32Array(256);
  const gradientY = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    const angle = random() * Math.PI * 2;
    gradientX[i] = Math.cos(angle);
    gradientY[i] = Math.sin(angle);
  }

  const dot = (column: number, row: number, dx: number, dy: number): number => {
    const hash = permutation[((permutation[column & 255] ?? 0) + row) & 511] ?? 0;
    return (gradientX[hash] ?? 0) * dx + (gradientY[hash] ?? 0) * dy;
  };

  return (x, y, periodX, periodY) => {
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const dx = x - x0;
    const dy = y - y0;
    const u = dx * dx * dx * (dx * (dx * 6 - 15) + 10);
    const v = dy * dy * dy * (dy * (dy * 6 - 15) + 10);
    const left = ((x0 % periodX) + periodX) % periodX;
    const right = (left + 1) % periodX;
    const upper = ((y0 % periodY) + periodY) % periodY;
    const lower = (upper + 1) % periodY;
    const top = dot(left, upper, dx, dy);
    const topRight = dot(right, upper, dx - 1, dy);
    const bottom = dot(left, lower, dx, dy - 1);
    const bottomRight = dot(right, lower, dx - 1, dy - 1);
    const a = top + (topRight - top) * u;
    const b = bottom + (bottomRight - bottom) * u;
    return (a + (b - a) * v) * 1.45;
  };
}

/** Layered noise over the unit square; whole-number frequencies keep it tileable. */
function fractal(
  noise: Noise,
  u: number,
  v: number,
  frequencyX: number,
  frequencyY: number,
  octaves: number,
): number {
  let sum = 0;
  let amplitude = 0.5;
  let scale = 1;
  for (let octave = 0; octave < octaves; octave++) {
    const fx = frequencyX * scale;
    const fy = frequencyY * scale;
    sum += amplitude * noise(u * fx, v * fy, fx, fy);
    amplitude *= 0.52;
    scale *= 2;
  }
  return sum;
}

function cloudDensity(shape: Noise, detail: Noise, u: number, v: number): number {
  // Bending the coordinates turns round noise blobs into fronts and streaks.
  const x = u + fractal(detail, u, v, 3, 3, 6) * 0.1;
  const y = v + fractal(detail, u + 0.37, v + 0.71, 3, 3, 6) * 0.08;

  // Where there is weather at all: leaves wide stretches of clear sky.
  const weather = smoothstep(-0.2, 0.42, fractal(detail, x + 0.5, y + 0.12, 3, 4, 3));
  if (weather === 0) return 0;
  // The less weather, the higher the bar to clear, so edges break into small puffs.
  const body = 0.5 + fractal(shape, x, y, 14, 22, 6) * 1.05;
  return smoothstep(0, 0.38, body - (1 - weather * 0.62)) * (0.5 + 0.5 * weather);
}

async function renderCloudTile(): Promise<HTMLCanvasElement> {
  const size = CLOUD_TILE_SIZE;
  const shape = createNoise(1914);
  const detail = createNoise(1945);
  const density = new Float32Array(size * size);

  let sliceStart = performance.now();
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      density[y * size + x] = cloudDensity(shape, detail, x / size, y / size);
    }
    if (performance.now() - sliceStart > SLICE_MS) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      sliceStart = performance.now();
    }
  }

  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext("2d");
  if (!context) return canvas;
  const image = context.createImageData(size, size);
  const { data } = image;
  for (let y = 0; y < size; y++) {
    const shadowRow = ((y - SHADOW_Y + size) % size) * size;
    for (let x = 0; x < size; x++) {
      const cloud = (density[y * size + x] ?? 0) * CLOUD_ALPHA;
      const shadow = (density[shadowRow + ((x - SHADOW_X + size) % size)] ?? 0) * SHADOW_ALPHA;
      const alpha = cloud + shadow * (1 - cloud);
      const light = alpha > 0 ? cloud / alpha : 0;
      const at = (y * size + x) * 4;
      data[at] = 247 * light;
      data[at + 1] = 250 * light;
      data[at + 2] = 255 * light;
      data[at + 3] = alpha * 255;
    }
  }
  context.putImageData(image, 0, 0);
  return canvas;
}

let tile: Promise<HTMLCanvasElement> | null = null;

/** Rendered on first use and shared from then on. */
export function getCloudTile(): Promise<HTMLCanvasElement> {
  tile ??= renderCloudTile();
  return tile;
}
