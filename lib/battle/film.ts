import { toMesh } from "@/lib/conquest/mesh";
import type { WarFilm } from "@/lib/conquest/types";
import { type Grid, polygonsOf } from "./grid";
import type { BattleSideInput } from "./types";
import type { War } from "./war";

/** How far past the land of a side its sheet goes on, in squares. */
const OVERHANG = 4;
/** The same around islets that are too small for a cell of their own. */
const ISLET_OVERHANG = 3;

/** Everything about a war that is drawn from moment to moment, except cameras and markers. */
export function filmLand(
  grid: Grid,
  war: War,
  sides: readonly BattleSideInput[],
): Pick<WarFilm, "kind" | "sides" | "grid" | "lands" | "home" | "squares" | "cells" | "flips"> {
  const { width, height, count, cell } = grid;
  const sideOfCountry = sides.flatMap((side, s) => side.countries.map(() => s));
  // From x counted from the emptiest meridian to x across the world.
  const shift = grid.west / 360 + 0.5;
  const home = new Uint8Array(count);
  for (let c = 0; c < count; c += 1) home[c] = sideOfCountry[grid.country[c]!]!;

  const squares: number[] = [];
  const cells: number[] = [];
  sides.forEach((_, side) => {
    const shown = spread(grid, home, side);
    for (const { polygon, country, host } of grid.islets) {
      if (host === -1 || sideOfCountry[country] !== side) continue;
      for (const square of around(grid, polygon)) if (shown[square] === -1) shown[square] = host;
    }
    shown.forEach((c, square) => {
      if (c === -1) return;
      squares.push(side * width * height + square);
      cells.push(c);
    });
  });

  const { flips } = war;
  return {
    kind: "war",
    sides: sides.map((side) => side.id),
    grid: { x: grid.x0 + shift, y: grid.y0, cell, width, height },
    lands: sides.map((side) =>
      toMesh(
        side.countries.flatMap((country) => polygonsOf(country.geometry)),
        (lng) => grid.worldX(lng) + shift,
      ),
    ),
    home,
    squares: Int32Array.from(squares),
    cells: Int32Array.from(cells),
    flips: {
      tick: Float32Array.from(flips, (flip) => flip.tick),
      cell: Int32Array.from(flips, (flip) => flip.cell),
      from: Uint8Array.from(flips, (flip) => flip.from),
      to: Uint8Array.from(flips, (flip) => flip.to),
    },
  };
}

/** For every square on or near a side's home, the closest cell of that home. Otherwise -1. */
function spread(grid: Grid, home: Uint8Array, side: number): Int32Array {
  const { width, height, count, column, row } = grid;
  const shown = new Int32Array(width * height).fill(-1);
  let edge: number[] = [];
  for (let c = 0; c < count; c += 1) {
    if (home[c] !== side) continue;
    const square = row[c]! * width + column[c]!;
    shown[square] = c;
    edge.push(square);
  }
  const steps = [1, -1, width, -width, width + 1, width - 1, -width + 1, -width - 1];
  for (let ring = 0; ring < OVERHANG; ring += 1) {
    const next: number[] = [];
    // Straight steps first, so that what is closest wins.
    for (const step of steps) {
      for (const square of edge) {
        const other = square + step;
        const isInside =
          other >= 0 && other < shown.length && Math.abs((other % width) - (square % width)) <= 1;
        if (!isInside || shown[other] !== -1) continue;
        shown[other] = shown[square]!;
        next.push(other);
      }
    }
    edge = next;
  }
  return shown;
}

/** The squares on and around a small polygon. */
function around(grid: Grid, polygon: number[][][]): number[] {
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const point of polygon[0] ?? []) {
    const [column, row] = grid.toSquares([point[0]!, point[1]!]);
    left = Math.min(left, column);
    right = Math.max(right, column);
    top = Math.min(top, row);
    bottom = Math.max(bottom, row);
  }
  const squares: number[] = [];
  const { width, height } = grid;
  for (let y = Math.floor(top) - ISLET_OVERHANG; y <= bottom + ISLET_OVERHANG; y += 1) {
    for (let x = Math.floor(left) - ISLET_OVERHANG; x <= right + ISLET_OVERHANG; x += 1) {
      if (x >= 0 && y >= 0 && x < width && y < height) squares.push(y * width + x);
    }
  }
  return squares;
}
