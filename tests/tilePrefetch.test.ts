import { describe, expect, it } from "vitest";
import { DEFAULT_CAMERA, EMPTY_SCENE } from "@/lib/constants";
import { posesAhead, tilesForCamera } from "@/lib/tilePrefetch";
import type { Keyframe } from "@/types/war";

const keyframe = (id: string, lng: number): Keyframe => ({
  id,
  scene: EMPTY_SCENE,
  camera: { ...DEFAULT_CAMERA, center: [lng, 50] },
  transitionMs: 1000,
});

describe("tilesForCamera", () => {
  it("starts with the tile under the centre", () => {
    // 15E 50N at tile zoom 5 is column 17, row 10.
    expect(tilesForCamera(DEFAULT_CAMERA, 1264, 716)[0]).toEqual({ z: 5, x: 17, y: 10 });
  });

  it("covers the whole stage without asking for much more", () => {
    const tiles = tilesForCamera(DEFAULT_CAMERA, 1264, 716);
    const width = 1264 / ((512 * 2 ** 4.1) / 32);
    const height = 716 / ((512 * 2 ** 4.1) / 32);
    expect(tiles.length).toBeGreaterThanOrEqual(Math.floor(width) * Math.floor(height));
    expect(tiles.length).toBeLessThanOrEqual((Math.ceil(width) + 1) * (Math.ceil(height) + 1));
  });

  it("wraps past the date line and stops at the poles", () => {
    const tiles = tilesForCamera({ center: [179.9, 84], zoom: 2, bearing: 0, pitch: 0 }, 1200, 900);
    expect(tiles.some((t) => t.x === 0)).toBe(true);
    for (const { x, y, z } of tiles) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(2 ** z);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThan(2 ** z);
    }
  });
});

describe("posesAhead", () => {
  it("begins at the playhead and comes round to the start", () => {
    const poses = posesAhead([keyframe("a", 0), keyframe("b", 10), keyframe("c", 20)], 1.4);
    expect(poses[0]?.center[0]).toBeCloseTo(10);
    expect(poses.at(-1)?.center[0]).toBeCloseTo(10);
    expect(poses.map((p) => Math.round(p.center[0]))).toEqual([10, 15, 20, 20, 0, 5, 10]);
  });
});
