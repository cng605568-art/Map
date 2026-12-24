/** Small, fast and repeatable: the same seed always fights the same war. */
export type Random = () => number;

export function createRandom(seed: number): Random {
  let state = seed >>> 0 || 1;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Smooth noise in -1..1 over space and time, so that fronts bulge instead of jitter. */
export class Noise {
  private readonly table = new Float32Array(4096);

  constructor(random: Random) {
    for (let i = 0; i < this.table.length; i += 1) this.table[i] = random() * 2 - 1;
  }

  private lattice(x: number, y: number, z: number): number {
    const hash = Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791);
    return this.table[(hash ^ (hash >>> 13)) & 4095]!;
  }

  at(x: number, y: number, z: number): number {
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const z0 = Math.floor(z);
    const fade = (t: number) => t * t * (3 - 2 * t);
    const fx = fade(x - x0);
    const fy = fade(y - y0);
    const fz = fade(z - z0);
    let sum = 0;
    for (let dz = 0; dz < 2; dz += 1) {
      const wz = dz ? fz : 1 - fz;
      for (let dy = 0; dy < 2; dy += 1) {
        const wy = dy ? fy : 1 - fy;
        const a = this.lattice(x0, y0 + dy, z0 + dz);
        const b = this.lattice(x0 + 1, y0 + dy, z0 + dz);
        sum += (a + (b - a) * fx) * wy * wz;
      }
    }
    return sum;
  }
}
