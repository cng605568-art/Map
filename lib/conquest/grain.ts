/*
 * The irregularity of a front, as a small repeating picture of offsets. Fronts are
 * drawn where the smooth one would be, moved by the offset at that place: they catch on
 * the same spots every time, the way real ones catch on rivers and towns.
 */

/** Samples across the picture, a power of two. */
export const GRAIN_SIZE = 256;
/** Squares of the war across the picture. */
export const GRAIN_SPAN = 64;

const OCTAVES = [
  { waves: 9, share: 0.5 },
  { waves: 21, share: 0.3 },
  { waves: 47, share: 0.17 },
  { waves: 101, share: 0.09 },
] as const;

function lattice(x: number, y: number, seed: number): number {
  let n = Math.imul(x + seed * 57, 374761393) + Math.imul(y + seed * 131, 668265263);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 2147483648 - 1;
}

/** Smooth noise in -1..1 that repeats after `waves`. */
function noise(u: number, v: number, waves: number, seed: number): number {
  const x = Math.floor(u);
  const y = Math.floor(v);
  const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
  const fx = fade(u - x);
  const fy = fade(v - y);
  const at = (i: number, j: number) => lattice((x + i) % waves, (y + j) % waves, seed);
  const top = at(0, 0) + (at(1, 0) - at(0, 0)) * fx;
  const bottom = at(0, 1) + (at(1, 1) - at(0, 1)) * fx;
  return top + (bottom - top) * fy;
}

let picture: Uint8Array<ArrayBuffer> | null = null;

/** Two bytes per sample: the offset across and down, 128 meaning none. */
export function grainPicture(): Uint8Array<ArrayBuffer> {
  if (picture) return picture;
  const bytes = new Uint8Array(GRAIN_SIZE * GRAIN_SIZE * 2);
  for (let j = 0; j < GRAIN_SIZE; j += 1) {
    for (let i = 0; i < GRAIN_SIZE; i += 1) {
      for (const axis of [0, 1]) {
        let sum = 0;
        OCTAVES.forEach(({ waves, share }, octave) => {
          const u = (i / GRAIN_SIZE) * waves;
          const v = (j / GRAIN_SIZE) * waves;
          sum += share * noise(u, v, waves, 1 + octave * 2 + axis);
        });
        bytes[(j * GRAIN_SIZE + i) * 2 + axis] = Math.round(
          128 + 127 * Math.max(-1, Math.min(1, sum * 1.35)),
        );
      }
    }
  }
  picture = bytes;
  return bytes;
}

/** Offset of the front at its most irregular, in squares of the war. */
export const ROUGHNESS = 1.65;
/** The finer pass over the picture: how much smaller, how much weaker, and where it starts. */
export const FINE = { scale: 5.3, share: 0.21, shift: 0.37 } as const;
const NONE = 128 / 255;

function sample(u: number, v: number): [number, number] {
  const bytes = grainPicture();
  const x = (u - Math.floor(u)) * GRAIN_SIZE - 0.5;
  const y = (v - Math.floor(v)) * GRAIN_SIZE - 0.5;
  const i = Math.floor(x);
  const j = Math.floor(y);
  const at = (di: number, dj: number, axis: number) => {
    const column = (i + di + GRAIN_SIZE) % GRAIN_SIZE;
    const row = (j + dj + GRAIN_SIZE) % GRAIN_SIZE;
    return bytes[(row * GRAIN_SIZE + column) * 2 + axis]! / 255 - NONE;
  };
  const mix = (axis: number) => {
    const top = at(0, 0, axis) + (at(1, 0, axis) - at(0, 0, axis)) * (x - i);
    const bottom = at(0, 1, axis) + (at(1, 1, axis) - at(0, 1, axis)) * (x - i);
    return top + (bottom - top) * (y - j);
  };
  return [mix(0), mix(1)];
}

/** The offset the shaders use at a place, for shapes that have to look like their fronts. */
export function grainAt(x: number, y: number): [number, number] {
  const u = x / GRAIN_SPAN;
  const v = y / GRAIN_SPAN;
  const [ax, ay] = sample(u, v);
  const [bx, by] = sample(u * FINE.scale + FINE.shift, v * FINE.scale + FINE.shift);
  const all = 2 * ROUGHNESS;
  return [(ax + bx * FINE.share) * all, (ay + by * FINE.share) * all];
}
