import type { Position } from "geojson";
import { toMesh } from "@/lib/conquest/mesh";
import type { AdvanceFilm, ArrivalField, MovingLand } from "@/lib/conquest/types";
import type { FactionId, TerritoryMap } from "@/types/war";
import type { Field } from "./field";
import { NEUTRAL, type Overlay } from "./overlay";
import type { Regions } from "./regions";
import { RingBuilder } from "./rings";
import type { Timeline } from "./timeline";

/** Samples around the land that go on as its edge does, so that a smooth look past it works. */
const COLLAR = 5;
const TURN = 2 * Math.PI;

interface Faces {
  tails: number[];
  tips: number[];
}

/**
 * The transition as land that keeps its owner and land that changes hands, each cut into
 * triangles along the very borders the in-between shapes have, with the time at which
 * the front gets to each place.
 */
export function filmTransition(
  overlay: Overlay,
  regions: Regions,
  timelines: readonly Timeline[],
  moving: readonly FactionId[],
  untouched: readonly Position[][][][],
  still: TerritoryMap,
): AdvanceFilm {
  const { cycle, cycleFrom, cycleTo, edgeA, edgeB, edgeCount, positions } = overlay;
  const faces = new Map<string, Faces>();
  const groupOf = (face: number): string | null => {
    const region = regions.ofCycle[face]!;
    const from = cycleFrom[face]!;
    if (region < 0) return from === NEUTRAL ? null : `${from}`;
    return `${region}:${from}:${cycleTo[face]!}`;
  };
  const put = (group: string | null, tail: number, tip: number) => {
    if (group === null) return;
    const known = faces.get(group);
    if (known) {
      known.tails.push(tail);
      known.tips.push(tip);
    } else faces.set(group, { tails: [tail], tips: [tip] });
  };
  for (let e = 0; e < edgeCount; e += 1) {
    const left = groupOf(cycle[2 * e]!);
    const right = groupOf(cycle[2 * e + 1]!);
    if (left === right) continue;
    put(left, edgeA[e]!, edgeB[e]!);
    put(right, edgeB[e]!, edgeA[e]!);
  }

  const builder = new RingBuilder();
  const nodes = { base: positions, extra: [] };
  const idOf = (faction: number) => (faction === NEUTRAL ? null : moving[faction]!);
  const kept = untouched.map((polygons) => polygons.slice());
  const lands: MovingLand[] = [];
  const fields: ArrivalField[] = [];
  const fieldOf = new Map<number, number>();

  for (const [group, { tails, tips }] of faces) {
    const polygons = builder.build(tails, tips, nodes);
    if (!group.includes(":")) {
      kept[Number(group)]!.push(...polygons);
      continue;
    }
    const [region = 0, from = NEUTRAL, to = NEUTRAL] = group.split(":").map(Number);
    const { retreat } = regions.list[region]!;
    const { field, flipAt } = timelines[region]!;
    if (field && !fieldOf.has(region)) {
      fieldOf.set(region, fields.push(toArrival(field, retreat)) - 1);
    }
    lands.push({
      from: idOf(from),
      to: idOf(to),
      mesh: toMesh(polygons),
      field: fieldOf.get(region) ?? null,
      // A front that falls back runs the other way, from the end to the start.
      flipAt: retreat ? 1 - flipAt : flipAt,
    });
  }

  const quiet = Object.entries(still).flatMap(([owner, land]) =>
    land ? [{ owner, mesh: toMesh(land.coordinates) }] : [],
  );
  const steady = kept.flatMap((polygons, faction) =>
    polygons.length > 0 ? [{ owner: moving[faction]!, mesh: toMesh(polygons) }] : [],
  );
  return { kind: "advance", still: [...quiet, ...steady], moving: lands, fields };
}

/** From Mercator radians, north up, to shares of the world, south down. */
function toArrival({ nx, ny, x0, y0, h, value, mask }: Field, retreat: boolean): ArrivalField {
  const out = new Float32Array(nx * ny);
  const isKnown = new Uint8Array(nx * ny);
  let edge: number[] = [];
  for (let j = 0; j < ny; j += 1) {
    for (let i = 0; i < nx; i += 1) {
      const n = j * nx + i;
      if (!mask[n]) continue;
      const at = (ny - 1 - j) * nx + i;
      out[at] = retreat ? 1 - value[n]! : value[n]!;
      isKnown[at] = 1;
      edge.push(at);
    }
  }
  for (let ring = 0; ring < COLLAR; ring += 1) {
    const next: number[] = [];
    const sums = new Map<number, { sum: number; count: number }>();
    for (const at of edge) {
      const column = at % nx;
      for (const [other, isInside] of [
        [at - 1, column > 0],
        [at + 1, column < nx - 1],
        [at - nx, at >= nx],
        [at + nx, at < nx * (ny - 1)],
      ] as const) {
        if (!isInside || isKnown[other]) continue;
        const known = sums.get(other) ?? { sum: 0, count: 0 };
        known.sum += out[at]!;
        known.count += 1;
        sums.set(other, known);
      }
    }
    for (const [at, { sum, count }] of sums) {
      out[at] = sum / count;
      isKnown[at] = 1;
      next.push(at);
    }
    edge = next;
  }
  return {
    x: 0.5 + x0 / TURN,
    y: 0.5 - (y0 + (ny - 1) * h) / TURN,
    step: h / TURN,
    width: nx,
    height: ny,
    value: out,
  };
}
