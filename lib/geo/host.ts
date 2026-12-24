import type { Position } from "geojson";
import { filmBuffers } from "@/lib/conquest/films";
import { animateTransition } from "@/lib/frontMorph";
import type { Territory, TerritoryMap } from "@/types/war";
import { type EngineUpdate, PaintEngine, repairRegion } from "./engine";
import type { EngineReply, EngineRequest, MorphShape } from "./protocol";
import { packRegion } from "./region";
import {
  type PackedPolygons,
  buffersOf,
  packGeometry,
  unpackPolygons,
  unpackTerritory,
} from "./transfer";

export interface GeoHost {
  receive(request: EngineRequest): void;
}

type Post = (reply: EngineReply, transfer: ArrayBuffer[]) => void;

/** Everything behind the message boundary. Runs in the worker, or inline without one. */
export function createGeoHost(post: Post): GeoHost {
  const engine = new PaintEngine();

  const adopt = (base: Extract<EngineRequest, { type: "begin" }>["base"]) => {
    for (const { id, land, trusted } of base) {
      const polygons = land ? unpackPolygons(land) : [];
      engine.setTerritory(id, trusted ? polygons.flat() : repairRegion(polygons));
    }
  };

  const reply = (job: number, update: EngineUpdate) => {
    const transfer: ArrayBuffer[] = [];
    const changed = [...update.changed].map(([id, region]) => {
      if (region.length === 0) return { id, land: null };
      const land = packRegion(region);
      transfer.push(...buffersOf(land));
      return { id, land };
    });
    post(
      { type: "update", job, changed, gainedKm2: update.gainedKm2, lostKm2: update.lostKm2 },
      transfer,
    );
  };

  const handle = (request: EngineRequest) => {
    switch (request.type) {
      case "land":
        engine.setLand(unpackPolygons(request.land));
        return;
      case "begin":
        engine.endStroke();
        adopt(request.base);
        engine.beginStroke(request.options);
        return;
      case "paint": {
        const points: Position[] = [];
        for (let i = 0; i < request.points.length; i += 2) {
          points.push([request.points[i]!, request.points[i + 1]!]);
        }
        const update: EngineUpdate =
          points.length > 0
            ? engine.paint(points)
            : { changed: new Map(), gainedKm2: 0, lostKm2: {} };
        if (request.last) engine.endStroke();
        reply(request.job, update);
        return;
      }
      case "assign":
        engine.endStroke();
        adopt(request.base);
        reply(request.job, engine.assign(request.factionId, unpackPolygons(request.area)));
        return;
      case "transition":
        transition(request, post);
    }
  };

  return {
    receive(request) {
      try {
        handle(request);
      } catch (error) {
        if (request.type === "land") return;
        const message = error instanceof Error ? error.message : "The geometry engine failed.";
        post({ type: "failed", job: request.job, message }, []);
      }
    },
  };
}

function transition(request: Extract<EngineRequest, { type: "transition" }>, post: Post): void {
  const shapes = request.ends.shapes.map(unpackTerritory);
  const [from, to] = [0, 1].map((end) => {
    const map: TerritoryMap = {};
    for (const [id, shape] of Object.entries(request.ends.states[end] ?? {})) {
      map[id] = shape === null ? null : (shapes[shape] ?? null);
    }
    return map;
  }) as [TerritoryMap, TerritoryMap];

  const packed: PackedPolygons[] = [];
  const known = new Map<NonNullable<Territory>, number>();
  const { states: between, film } = animateTransition(from, to, request.steps);
  const states = between.map((state) => {
    const out: Record<string, MorphShape> = {};
    for (const [id, territory] of Object.entries(state)) {
      if (!territory) out[id] = null;
      else if (territory === from[id]) out[id] = "from";
      else if (territory === to[id]) out[id] = "to";
      else {
        let index = known.get(territory);
        if (index === undefined) {
          index = packed.push(packGeometry(territory)) - 1;
          known.set(territory, index);
        }
        out[id] = index;
      }
    }
    return out;
  });
  post({ type: "transition", job: request.job, shapes: packed, states, film }, [
    ...packed.flatMap(buffersOf),
    ...(film ? filmBuffers(film) : []),
  ]);
}
