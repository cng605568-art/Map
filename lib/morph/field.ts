import type { Position } from "geojson";
import type { Overlay } from "./overlay";
import { PaceMeter } from "./pacing";
import type { Region } from "./regions";

/**
 * When does the front reach each point? Solved as a travel-time (Eikonal) problem with fast
 * marching on a Mercator grid, travelling only through the land that changes hands, so the front
 * bends round bays and gulfs instead of jumping across them.
 */

const EARTH_KM = 6371.0088;
const RAD = Math.PI / 180;
const MAX_LAT = 86;
/**
 * Distances this many cells from a border are measured exactly rather than marched. Must span the
 * whole collar around the land (two diagonal steps), or nodes beyond a border are never reached.
 */
const EXACT_CELLS = 3;
const MAX_NODES = 420_000;
/** Small bumps along the front: their spacing as a share of the thickness, and their depth. */
const BUMP_SPACING = 0.42;
const BUMP_DEPTH = 0.11;
/** Blur radius as a share of the region's thickness, and its limits in cells. */
const SMOOTHING_SHARE = 0.13;
const MIN_SMOOTHING = 0.7;
const MAX_SMOOTHING = 14;
/** Fronts never advance evenly: local speed varies by up to about this factor either way. */
const SPEED_VARIATION = 0.42;
/** Stands in for "never reached" outside the marched area, in whatever unit the field is in. */
export const NEVER = 1e9;

const TRIAL = 1;
const ACCEPTED = 2;
const IGNORED = 3;

export interface Field {
  nx: number;
  ny: number;
  /** Mercator radians of node (0, 0) and the node spacing. */
  x0: number;
  y0: number;
  h: number;
  /** Arrival value per node. In km when solved, rescaled to playback time by the caller. */
  value: Float32Array;
  mask: Uint8Array;
  /** Nodes on the land itself. */
  inside: Uint8Array;
  /** Grid squares (by lower-left node) the front can cross. */
  squares: Int32Array;
  /** Largest value on the land itself, km. */
  reach: number;
}

/** Places a front starts from without a shared border, with a head start penalty in km. */
export interface PointSeeds {
  points: Position[];
  offsets: number[];
}

export function mercatorY(lat: number): number {
  const clamped = Math.min(MAX_LAT, Math.max(-MAX_LAT, lat));
  return Math.asinh(Math.tan(clamped * RAD));
}

export function latitudeOf(y: number): number {
  return Math.atan(Math.sinh(y)) / RAD;
}

interface Outline {
  /** Flat ax, ay, bx, by in Mercator radians with the region on the left. */
  coords: Float64Array;
  halfEdges: number[];
}

function project(overlay: Overlay, halfEdges: number[]): Outline {
  const { positions, edgeA, edgeB } = overlay;
  const coords = new Float64Array(halfEdges.length * 4);
  halfEdges.forEach((h, i) => {
    const a = positions[edgeA[h >> 1]!]!;
    const b = positions[edgeB[h >> 1]!]!;
    const tail = h & 1 ? b : a;
    const tip = h & 1 ? a : b;
    coords[4 * i] = tail[0]! * RAD;
    coords[4 * i + 1] = mercatorY(tail[1]!);
    coords[4 * i + 2] = tip[0]! * RAD;
    coords[4 * i + 3] = mercatorY(tip[1]!);
  });
  return { coords, halfEdges };
}

/**
 * Returns null when the region is too small or too thin to show a moving front.
 * `resolution` is the number of cells across a compact region.
 */
export function solveField(
  overlay: Overlay,
  region: Region,
  resolution: number,
  start: PointSeeds | null,
): Field | null {
  const outline = project(overlay, region.outline);
  const { coords } = outline;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let area = 0;
  let perimeter = 0;
  for (let i = 0; i < coords.length; i += 4) {
    const ax = coords[i]!;
    const ay = coords[i + 1]!;
    const bx = coords[i + 2]!;
    const by = coords[i + 3]!;
    minX = Math.min(minX, ax);
    maxX = Math.max(maxX, ax);
    minY = Math.min(minY, ay);
    maxY = Math.max(maxY, ay);
    perimeter += Math.hypot(bx - ax, by - ay);
  }
  for (let i = 0; i < coords.length; i += 4) {
    area +=
      ((coords[i]! - minX) * (coords[i + 3]! - minY) -
        (coords[i + 2]! - minX) * (coords[i + 1]! - minY)) /
      2;
  }
  const width = maxX - minX;
  const height = maxY - minY;
  if (!(area > 0) || !(perimeter > 0)) return null;

  // A long thin strip needs cells sized to its width, not its length.
  const thickness = (2 * area) / perimeter;
  let h = Math.min(Math.max(width, height) / resolution, thickness / 10);
  h = Math.max(h, Math.sqrt((width * height) / MAX_NODES), Math.max(width, height) / 2000);
  if (thickness < h) return null;
  // Wide enough that the blur's longest stride cannot wrap from one row's land to the next.
  const margin = 8;
  const nx = Math.ceil(width / h) + 2 * margin + 1;
  const ny = Math.ceil(height / h) + 2 * margin + 1;
  // Off-centre so grid lines do not coincide with straight borders on round coordinates.
  const x0 = minX - (margin - 0.37) * h;
  const y0 = minY - (margin - 0.41) * h;

  const grid: Grid = { nx, ny, x0, y0, h };
  const inside = fillInside(grid, coords);
  const mask = growMask(grid, coords, inside);
  let insideCount = 0;
  for (let n = 0; n < inside.length; n++) insideCount += inside[n]!;
  if (insideCount < 12) return null;

  const slowness = buildSlowness(grid, Math.max(width, height));
  let distance: Float64Array;
  if (region.seeds.length > 0) {
    const band = exactBand(grid, project(overlay, region.seeds).coords, inside, slowness);
    distance = march(grid, mask, slowness, band, null);
  } else {
    distance = march(grid, mask, slowness, null, start ?? centre(grid, coords, inside, mask, slowness));
  }

  let reach = 0;
  for (let n = 0; n < inside.length; n++) {
    if (inside[n] && distance[n]! < Infinity && distance[n]! > reach) reach = distance[n]!;
  }
  if (!(reach > 0)) return null;

  const value = new Float32Array(nx * ny);
  const floor = reach * 1e-4;
  const time = (toGoal: Float64Array | null) => {
    for (let n = 0; n < value.length; n++) {
      if (mask[n]) value[n] = reach * progress(distance[n]!, toGoal ? toGoal[n]! : Infinity, reach, floor);
    }
  };
  if (region.goals.length > 0) {
    const band = exactBand(grid, project(overlay, region.goals).coords, inside, slowness);
    time(march(grid, mask, slowness, band, null));
    // Along a wide front this brings the whole line in together. A stroke across enemy land has
    // goals all along its sides, though, and waiting for them would hold everything back until
    // the last moment: there the front simply follows the stroke.
    const meter = new PaceMeter();
    meter.addField(grid, inside, (n) => value[n]! / reach);
    if (!meter.steady()) time(null);
  } else time(null);
  smooth(grid, value, mask, (thickness / h) * SMOOTHING_SHARE);
  if (region.seeds.length === 0) rebase(value, inside, reach);
  roughen(grid, value, mask, reach, thickness * BUMP_SPACING);
  for (let n = 0; n < value.length; n++) if (!mask[n]) value[n] = NEVER;

  return { ...grid, value, mask, inside, squares: listSquares(grid, mask), reach };
}

/**
 * Share of the journey done, 0..1. Where the front has a line to reach, every stretch of it
 * arrives together however deep the advance is there; elsewhere the front simply rolls on at a
 * steady pace until the farthest corner falls.
 */
function progress(done: number, toGoal: number, reach: number, floor: number): number {
  if (done === Infinity) return 1;
  if (toGoal <= 0) return 1 - toGoal / (Math.abs(done) - toGoal + floor);
  const left = Math.max(Math.min(toGoal, reach - done), floor);
  return done / (Math.abs(done) + left);
}

interface Grid {
  nx: number;
  ny: number;
  x0: number;
  y0: number;
  h: number;
}

/** Even-odd scanline fill, exact at the grid nodes. */
function fillInside(grid: Grid, coords: Float64Array): Uint8Array {
  const { nx, ny, x0, y0, h } = grid;
  const inside = new Uint8Array(nx * ny);
  const rows: number[][] = Array.from({ length: ny }, () => []);
  for (let i = 0; i < coords.length; i += 4) {
    let ax = coords[i]!;
    let ay = coords[i + 1]!;
    let bx = coords[i + 2]!;
    let by = coords[i + 3]!;
    if (ay === by) continue;
    if (ay > by) [ax, ay, bx, by] = [bx, by, ax, ay];
    const first = Math.max(0, Math.ceil((ay - y0) / h));
    for (let j = first; j < ny && y0 + j * h < by; j++) {
      rows[j]!.push(ax + ((bx - ax) * (y0 + j * h - ay)) / (by - ay));
    }
  }
  for (let j = 0; j < ny; j++) {
    const hits = rows[j]!.sort((p, q) => p - q);
    for (let k = 0; k + 1 < hits.length; k += 2) {
      const to = Math.min(nx - 1, Math.floor((hits[k + 1]! - x0) / h));
      for (let i = Math.max(0, Math.ceil((hits[k]! - x0) / h)); i <= to; i++) inside[j * nx + i] = 1;
    }
  }
  return inside;
}

/**
 * The land plus a collar of one to two cells, so every square touching the land has four usable
 * corners and the front runs cleanly past the coast before it is clipped to it.
 */
function growMask(grid: Grid, coords: Float64Array, inside: Uint8Array): Uint8Array {
  const { nx, ny, x0, y0, h } = grid;
  const touched = inside.slice();
  for (let i = 0; i < coords.length; i += 4) {
    const ax = (coords[i]! - x0) / h;
    const ay = (coords[i + 1]! - y0) / h;
    const dx = (coords[i + 2]! - x0) / h - ax;
    const dy = (coords[i + 3]! - y0) / h - ay;
    const steps = Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) * 3) + 1;
    for (let s = 0; s <= steps; s++) {
      const n = Math.floor(ay + (dy * s) / steps) * nx + Math.floor(ax + (dx * s) / steps);
      touched[n] = touched[n + 1] = touched[n + nx] = touched[n + nx + 1] = 1;
    }
  }
  const mask = new Uint8Array(nx * ny);
  for (let j = 1; j < ny - 1; j++) {
    for (let n = j * nx + 1; n < j * nx + nx - 1; n++) {
      if (!touched[n]) continue;
      mask[n] = 1;
      mask[n - 1] = mask[n + 1] = mask[n - nx] = mask[n + nx] = 1;
      mask[n - nx - 1] = mask[n - nx + 1] = mask[n + nx - 1] = mask[n + nx + 1] = 1;
    }
  }
  return mask;
}

function listSquares(grid: Grid, mask: Uint8Array): Int32Array {
  const { nx, ny } = grid;
  const squares: number[] = [];
  for (let j = 0; j < ny - 1; j++) {
    for (let n = j * nx; n < j * nx + nx - 1; n++) {
      if (mask[n] || mask[n + 1] || mask[n + nx] || mask[n + nx + 1]) squares.push(n);
    }
  }
  return Int32Array.from(squares);
}

function latticeNoise(ix: number, iy: number): number {
  let n = Math.imul(ix, 374761393) + Math.imul(iy, 668265263);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 2147483648 - 1;
}

function valueNoise(x: number, y: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const low = latticeNoise(ix, iy) * (1 - sx) + latticeNoise(ix + 1, iy) * sx;
  const high = latticeNoise(ix, iy + 1) * (1 - sx) + latticeNoise(ix + 1, iy + 1) * sx;
  return low * (1 - sy) + high * sy;
}

/** Kilometres per cell at each node, with a fixed unevenness so salients and pockets form. */
function buildSlowness(grid: Grid, extent: number): Float32Array {
  const { nx, ny, x0, y0, h } = grid;
  const slowness = new Float32Array(nx * ny);
  const wave = extent * 0.22;
  for (let j = 0; j < ny; j++) {
    const y = y0 + j * h;
    const km = (EARTH_KM * h) / Math.cosh(y);
    for (let i = 0; i < nx; i++) {
      const u = (x0 + i * h) / wave;
      const v = y / wave;
      const noise = valueNoise(u, v) * 0.65 + valueNoise(u * 2.3 + 17, v * 2.3 - 9) * 0.35;
      slowness[j * nx + i] = km * Math.exp(noise * SPEED_VARIATION);
    }
  }
  return slowness;
}

/**
 * Exact signed distance (km) to the given segments for nodes close to them, Infinity elsewhere.
 * Negative beyond the border, which lets the front start flush with it instead of in steps.
 */
function exactBand(
  grid: Grid,
  segments: Float64Array,
  inside: Uint8Array,
  slowness: Float32Array,
): Float64Array {
  const { nx, ny, x0, y0, h } = grid;
  const best = new Float64Array(nx * ny).fill(Infinity);
  const beyond = new Uint8Array(nx * ny);
  const reach = EXACT_CELLS;
  for (let s = 0; s < segments.length; s += 4) {
    const ax = (segments[s]! - x0) / h;
    const ay = (segments[s + 1]! - y0) / h;
    const dx = (segments[s + 2]! - x0) / h - ax;
    const dy = (segments[s + 3]! - y0) / h - ay;
    const lengthSq = dx * dx + dy * dy;
    if (lengthSq === 0) continue;
    const length = Math.sqrt(lengthSq);
    const j1 = Math.min(ny - 1, Math.floor(Math.max(ay, ay + dy) + reach));
    for (let j = Math.max(0, Math.ceil(Math.min(ay, ay + dy) - reach)); j <= j1; j++) {
      // Only the stretch of the row that can be near a slanted segment.
      let low = Math.min(ax, ax + dx);
      let high = Math.max(ax, ax + dx);
      if (Math.abs(dy) > 1e-9) {
        const spread = (reach * length) / Math.abs(dy);
        const cross = ax + (dx * (j - ay)) / dy;
        low = Math.max(low, cross - spread);
        high = Math.min(high, cross + spread);
      }
      const i1 = Math.min(nx - 1, Math.floor(high + reach));
      for (let i = Math.max(0, Math.ceil(low - reach)); i <= i1; i++) {
        const px = i - ax;
        const py = j - ay;
        const t = Math.min(1, Math.max(0, (px * dx + py * dy) / lengthSq));
        const d = Math.hypot(px - dx * t, py - dy * t);
        if (d > reach) continue;
        const n = j * nx + i;
        const right = dx * py - dy * px < 0;
        if (d < best[n]! - 1e-9) {
          best[n] = d;
          beyond[n] = right ? 1 : 0;
        } else if (right && d < best[n]! + 1e-9) beyond[n] = 1;
      }
    }
  }
  for (let n = 0; n < best.length; n++) {
    if (best[n] === Infinity) continue;
    best[n]! *= beyond[n] && !inside[n] ? -slowness[n]! : slowness[n]!;
  }
  return best;
}

/** The point deepest inside the region: where a nation with no land of its own rises from. */
function centre(
  grid: Grid,
  coords: Float64Array,
  inside: Uint8Array,
  mask: Uint8Array,
  slowness: Float32Array,
): PointSeeds {
  const depth = march(grid, mask, slowness, exactBand(grid, coords, inside, slowness), null);
  let best = -1;
  for (let n = 0; n < depth.length; n++) {
    if (inside[n] && depth[n]! < Infinity && (best < 0 || depth[n]! > depth[best]!)) best = n;
  }
  const i = best % grid.nx;
  const j = (best - i) / grid.nx;
  return {
    points: [[(grid.x0 + i * grid.h) / RAD, latitudeOf(grid.y0 + j * grid.h)]],
    offsets: [0],
  };
}

/** Fast marching over the masked nodes from an exact band and/or individual points. */
function march(
  grid: Grid,
  mask: Uint8Array,
  slowness: Float32Array,
  band: Float64Array | null,
  start: PointSeeds | null,
): Float64Array {
  const { nx, ny, x0, y0, h } = grid;
  const value = new Float64Array(nx * ny).fill(Infinity);
  const state = new Uint8Array(nx * ny);
  const heap = new MinHeap(value);
  const fixed = new Uint8Array(nx * ny);

  if (band) {
    for (let n = 0; n < band.length; n++) {
      if (!mask[n] || band[n] === Infinity) continue;
      value[n] = band[n]!;
      fixed[n] = 1;
      state[n] = band[n]! < 0 ? IGNORED : TRIAL;
      if (state[n] === TRIAL) heap.push(n);
    }
  }
  if (start) {
    start.points.forEach((point, k) => {
      const px = (point[0]! * RAD - x0) / h;
      const py = (mercatorY(point[1]!) - y0) / h;
      for (let j = Math.ceil(py - 3); j <= py + 3; j++) {
        for (let i = Math.ceil(px - 3); i <= px + 3; i++) {
          if (i < 0 || j < 0 || i >= nx || j >= ny) continue;
          const n = j * nx + i;
          const d = start.offsets[k]! + Math.hypot(i - px, j - py) * slowness[n]!;
          if (!mask[n] || d >= value[n]!) continue;
          value[n] = d;
          state[n] = TRIAL;
          heap.push(n);
        }
      }
    });
  }

  const usable = (n: number) => (state[n] === ACCEPTED ? value[n]! : Infinity);
  while (heap.size > 0) {
    const n = heap.pop();
    if (state[n] !== TRIAL) continue;
    state[n] = ACCEPTED;
    for (let k = 0; k < 4; k++) {
      const m = k === 0 ? n - 1 : k === 1 ? n + 1 : k === 2 ? n - nx : n + nx;
      if (m < 0 || m >= value.length || !mask[m] || fixed[m] || state[m] === ACCEPTED) continue;
      const a = Math.min(usable(m - 1), usable(m + 1));
      const b = Math.min(usable(m - nx), usable(m + nx));
      const f = slowness[m]!;
      const gap = Math.abs(a - b);
      const next = gap >= f ? Math.min(a, b) + f : (a + b + Math.sqrt(2 * f * f - gap * gap)) / 2;
      if (next >= value[m]!) continue;
      value[m] = next;
      state[m] = TRIAL;
      heap.push(m);
    }
  }
  return value;
}

/** Binary heap of node ids with lazy deletion: stale entries are skipped by the caller. */
class MinHeap {
  size = 0;
  private nodes = new Int32Array(1024);
  private keys = new Float64Array(1024);

  constructor(private readonly value: Float64Array) {}

  push(node: number): void {
    if (this.size === this.nodes.length) {
      const nodes = new Int32Array(this.size * 2);
      nodes.set(this.nodes);
      this.nodes = nodes;
      const keys = new Float64Array(this.size * 2);
      keys.set(this.keys);
      this.keys = keys;
    }
    const key = this.value[node]!;
    let i = this.size++;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (this.keys[parent]! <= key) break;
      this.nodes[i] = this.nodes[parent]!;
      this.keys[i] = this.keys[parent]!;
      i = parent;
    }
    this.nodes[i] = node;
    this.keys[i] = key;
  }

  pop(): number {
    const top = this.nodes[0]!;
    const size = --this.size;
    const node = this.nodes[size]!;
    const key = this.keys[size]!;
    let i = 0;
    for (;;) {
      let child = 2 * i + 1;
      if (child >= size) break;
      if (child + 1 < size && this.keys[child + 1]! < this.keys[child]!) child++;
      if (this.keys[child]! >= key) break;
      this.nodes[i] = this.nodes[child]!;
      this.keys[i] = this.keys[child]!;
      i = child;
    }
    this.nodes[i] = node;
    this.keys[i] = key;
    return top;
  }
}

/**
 * Blur within the mask, rounding the creases where two waves meet. Missing neighbours are
 * extrapolated, so the field keeps its slope and its values right up to the old and new borders.
 */
function smooth(grid: Grid, value: Float32Array, mask: Uint8Array, radius: number): void {
  const { nx } = grid;
  const sigma = Math.min(MAX_SMOOTHING, Math.max(MIN_SMOOTHING, radius));
  const nodes: number[] = [];
  for (let n = 0; n < mask.length; n++) if (mask[n]) nodes.push(n);
  let source: Float32Array = value;
  let target: Float32Array = value.slice();
  // Wide strides first for reach, then single steps to clean up. Each pass adds stride² / 2 to
  // the variance of the blur.
  let variance = sigma * sigma;
  let stride = Math.max(1, Math.round(sigma / 2));
  let passes = 0;
  while (variance > 0) {
    for (const step of [stride, stride * nx]) {
      for (let k = 0; k < nodes.length; k++) {
        const n = nodes[k]!;
        const here = source[n]!;
        target[n] =
          mask[n - step] && mask[n + step]
            ? (source[n - step]! + 2 * here + source[n + step]!) / 4
            : here;
      }
      [source, target] = [target, source];
    }
    variance -= (stride * stride) / 2;
    passes++;
    if (passes % 3 === 0 || variance < stride * stride) stride = Math.max(1, stride - 1);
  }
  if (source !== value) value.set(source);
}

/** The blur flattens the tip of a front that starts from a point: start it at zero again. */
function rebase(value: Float32Array, inside: Uint8Array, reach: number): void {
  let least = Infinity;
  for (let n = 0; n < value.length; n++) if (inside[n] && value[n]! < least) least = value[n]!;
  if (!(least > 0 && least < reach / 2)) return;
  const scale = reach / (reach - least);
  for (let n = 0; n < value.length; n++) value[n] = (value[n]! - least) * scale;
}

/**
 * Gives the front the small irregularities of a real one. The bumps are too shallow to outrun the
 * field's own slope, so they never break off as islands, and they fade out at both ends so the
 * old and the new border stay exact.
 */
function roughen(
  grid: Grid,
  value: Float32Array,
  mask: Uint8Array,
  reach: number,
  spacing: number,
): void {
  const { nx, ny, x0, y0, h } = grid;
  for (let j = 0; j < ny; j++) {
    const y = y0 + j * h;
    const depth = (BUMP_DEPTH * spacing * EARTH_KM) / Math.cosh(y);
    for (let i = 0; i < nx; i++) {
      const n = j * nx + i;
      if (!mask[n]) continue;
      const share = value[n]! / reach;
      if (share <= 0 || share >= 1) continue;
      const u = (x0 + i * h) / spacing;
      const v = y / spacing;
      const noise = valueNoise(u + 5, v + 31) * 0.7 + valueNoise(u * 2.1 - 3, v * 2.1 + 11) * 0.3;
      value[n] = value[n]! + 4 * share * (1 - share) * depth * noise;
    }
  }
}

/** Bilinear sample at a lng/lat position on or near the region. */
export function sampleField(field: Field, lng: number, lat: number): number {
  const { nx, ny, x0, y0, h, value } = field;
  const gx = Math.min(nx - 1.001, Math.max(0, (lng * RAD - x0) / h));
  const gy = Math.min(ny - 1.001, Math.max(0, (mercatorY(lat) - y0) / h));
  const i = Math.floor(gx);
  const j = Math.floor(gy);
  const fx = gx - i;
  const fy = gy - j;
  const n = j * nx + i;
  return (
    (value[n]! * (1 - fx) + value[n + 1]! * fx) * (1 - fy) +
    (value[n + nx]! * (1 - fx) + value[n + nx + 1]! * fx) * fy
  );
}

/**
 * Closed loops around everything reached before `level`, as flat lng/lat pairs with the reached
 * side on the left. Loops overrun the land; the caller clips them to it.
 */
export function traceFront(field: Field, level: number): Float64Array[] {
  const { nx, value, squares, x0, y0, h } = field;
  // Grid edges: 2n runs from node n to n + 1, 2n + 1 from node n to n + nx.
  const next = new Map<number, number>();
  const crossings = [0, 0, 0, 0];
  for (let s = 0; s < squares.length; s++) {
    const n = squares[s]!;
    const c0 = value[n]! < level;
    const c1 = value[n + 1]! < level;
    const c2 = value[n + nx + 1]! < level;
    const c3 = value[n + nx]! < level;
    if (c0 === c1 && c1 === c2 && c2 === c3) continue;
    const corner = [c0, c1, c2, c3];
    crossings[0] = 2 * n;
    crossings[1] = 2 * (n + 1) + 1;
    crossings[2] = 2 * (n + nx);
    crossings[3] = 2 * n + 1;
    const saddle = c0 === c2 && c1 === c3;
    let step = 1;
    if (saddle) {
      const middle = (value[n]! + value[n + 1]! + value[n + nx]! + value[n + nx + 1]!) / 4;
      step = middle < level ? 1 : 3;
    }
    for (let k = 0; k < 4; k++) {
      if (!corner[k] || corner[(k + 1) % 4]) continue;
      let out = (k + step) % 4;
      if (!saddle) while (corner[out] || !corner[(out + 1) % 4]) out = (out + 1) % 4;
      next.set(crossings[k]!, crossings[out]!);
    }
  }

  const loops: Float64Array[] = [];
  const seen = new Set<number>();
  for (const first of next.keys()) {
    if (seen.has(first)) continue;
    const loop: number[] = [];
    let at: number | undefined = first;
    while (at !== undefined && !seen.has(at)) {
      seen.add(at);
      const n = at >> 1;
      const other = at & 1 ? n + nx : n + 1;
      const span = value[other]! - value[n]!;
      const t = Math.min(0.999, Math.max(0.001, (level - value[n]!) / span));
      const i = n % nx;
      const j = (n - i) / nx;
      loop.push(
        (x0 + (at & 1 ? i : i + t) * h) / RAD,
        latitudeOf(y0 + (at & 1 ? j + t : j) * h),
      );
      at = next.get(at);
    }
    if (loop.length >= 6) loops.push(Float64Array.from(loop));
  }
  return loops;
}
