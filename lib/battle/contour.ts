/*
 * Smooth outlines around marked grid squares. The mask is blurred a little first and
 * the outline runs along the half-way level, so the result has no stair steps.
 */

type Point = [x: number, y: number];

/** Three-tap blur in both directions; the edges of the mask must be empty. */
function blur(mask: Uint8Array, width: number, height: number): Float32Array {
  const across = new Float32Array(mask.length);
  const out = new Float32Array(mask.length);
  for (let i = 1; i < mask.length - 1; i += 1) {
    across[i] = (mask[i - 1]! + 2 * mask[i]! + mask[i + 1]!) / 4;
  }
  for (let i = width; i < mask.length - width; i += 1) {
    out[i] = (across[i - width]! + 2 * across[i]! + across[i + width]!) / 4;
  }
  for (let x = 0; x < width; x += 1) out[x] = out[(height - 1) * width + x] = 0;
  for (let y = 0; y < height; y += 1) out[y * width] = out[y * width + width - 1] = 0;
  return out;
}

/** Cuts every corner once. */
function soften(ring: Point[]): Point[] {
  const out: Point[] = [];
  ring.forEach(([ax, ay], i) => {
    const [bx, by] = ring[(i + 1) % ring.length]!;
    out.push([ax * 0.75 + bx * 0.25, ay * 0.75 + by * 0.25]);
    out.push([ax * 0.25 + bx * 0.75, ay * 0.25 + by * 0.75]);
  });
  return out;
}

function areaOf(ring: readonly Point[]): number {
  let sum = 0;
  ring.forEach(([ax, ay], i) => {
    const [bx, by] = ring[(i + 1) % ring.length]!;
    sum += ax * by - bx * ay;
  });
  return sum / 2;
}

function contains(ring: readonly Point[], [x, y]: Point): boolean {
  let inside = false;
  ring.forEach(([ax, ay], i) => {
    const [bx, by] = ring[(i + 1) % ring.length]!;
    if (ay > y !== by > y && x < ax + ((bx - ax) * (y - ay)) / (by - ay)) inside = !inside;
  });
  return inside;
}

/**
 * Polygons (outer ring first, rings closed) in squares from the mask's corner. y runs
 * down as in the mask, so outer rings come out clockwise there: counter-clockwise on a map.
 */
export function traceContours(mask: Uint8Array, width: number, height: number): Point[][][] {
  const level = blur(mask, width, height);
  // Each crossing of a grid line is named by the line: twice the index, plus 1 for vertical.
  const next = new Map<number, number>();
  const at = (x: number, y: number) => level[y * width + x]!;
  const horizontal = (x: number, y: number) => 2 * (y * width + x);
  const vertical = (x: number, y: number) => 2 * (y * width + x) + 1;

  for (let y = 0; y < height - 1; y += 1) {
    for (let x = 0; x < width - 1; x += 1) {
      const a = at(x, y) >= 0.5;
      const b = at(x + 1, y) >= 0.5;
      const c = at(x + 1, y + 1) >= 0.5;
      const d = at(x, y + 1) >= 0.5;
      const code = (a ? 8 : 0) | (b ? 4 : 0) | (c ? 2 : 0) | (d ? 1 : 0);
      if (code === 0 || code === 15) continue;
      const top = horizontal(x, y);
      const right = vertical(x + 1, y);
      const bottom = horizontal(x, y + 1);
      const left = vertical(x, y);
      // The marked side stays on the same hand all the way round.
      const link = (from: number, to: number) => next.set(from, to);
      switch (code) {
        case 1: link(bottom, left); break;
        case 2: link(right, bottom); break;
        case 3: link(right, left); break;
        case 4: link(top, right); break;
        case 5: link(top, left); link(bottom, right); break;
        case 6: link(top, bottom); break;
        case 7: link(top, left); break;
        case 8: link(left, top); break;
        case 9: link(bottom, top); break;
        case 10: link(left, bottom); link(right, top); break;
        case 11: link(right, top); break;
        case 12: link(left, right); break;
        case 13: link(bottom, right); break;
        case 14: link(left, bottom); break;
      }
    }
  }

  const point = (key: number): Point => {
    const i = key >> 1;
    const x = i % width;
    const y = Math.floor(i / width);
    const from = level[i]!;
    const to = level[key & 1 ? i + width : i + 1]!;
    const t = (0.5 - from) / (to - from);
    // Squares have their middle at .5, and so does the level measured there.
    return key & 1 ? [x + 0.5, y + 0.5 + t] : [x + 0.5 + t, y + 0.5];
  };

  const outers: Point[][] = [];
  const holes: Point[][] = [];
  while (next.size > 0) {
    const [start] = next.keys() as Iterable<number>;
    const ring: Point[] = [];
    let key: number | undefined = start;
    while (key !== undefined && next.has(key)) {
      ring.push(point(key));
      const following: number = next.get(key)!;
      next.delete(key);
      key = following;
    }
    if (ring.length < 3) continue;
    const smooth = soften(ring);
    // With y down, a positive area is clockwise to the eye.
    (areaOf(smooth) < 0 ? outers : holes).push(smooth);
  }
  const close = (ring: Point[]): Point[] => [...ring, ring[0]!];
  return outers.map((outer) => [
    close(outer),
    ...holes.filter((hole) => contains(outer, hole[0]!)).map(close),
  ]);
}
