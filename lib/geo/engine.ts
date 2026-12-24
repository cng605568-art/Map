import type { Position } from "geojson";
import type { FactionId, StrokeOptions } from "@/types/war";
import { cleanTerritory, combineTerritory } from "@/lib/geoOperations";
import { type Region, EMPTY_REGION, regionAreaKm2 } from "./fixed";
import { BrushPath, sweepPath, type PathSegment } from "./brush";
import { overlay, type OverlayOp, type OverlayResult } from "./overlay";
import { dissolve, hasCrossings, toRegion, toTerritory } from "./region";
import { sameRegion } from "./transfer";

export interface EngineUpdate {
  /** Only factions whose land differs from the previous update. */
  changed: Map<FactionId, Region>;
  gainedKm2: number;
  lostKm2: Record<FactionId, number>;
}

/**
 * Overlay with a safety net: if the fast path cannot link a result (damaged input), Turf
 * redoes the job, and if that fails too the land simply stays as it was for this step.
 */
export function combine(subject: Region, clip: Region, op: OverlayOp): OverlayResult {
  try {
    return overlay(subject, clip, op);
  } catch {
    try {
      const region = toRegion(combineTerritory(toTerritory(subject), toTerritory(clip), op));
      return { region, deltaKm2: regionAreaKm2(region) - regionAreaKm2(subject) };
    } catch {
      return { region: subject, deltaKm2: 0 };
    }
  }
}

/** Merges a faction's polygons and repairs outlines that cross themselves. */
export function repairRegion(polygons: readonly Region[]): Region {
  let region: Region;
  try {
    region = dissolve(polygons);
  } catch {
    region = polygons.flat();
  }
  if (!hasCrossings(region)) return region;
  try {
    return toRegion(cleanTerritory(toTerritory(region)));
  } catch {
    return region;
  }
}

/** Running totals for one stroke, so that every km² is reported exactly once. */
interface Ledger {
  gained: number;
  lost: Map<FactionId, number>;
}

interface Stroke {
  options: StrokeOptions;
  path: BrushPath;
  /** Area moved by the settled part of the stroke, signed, per faction. */
  settledKm2: Map<FactionId, number>;
  reported: Ledger;
}

/**
 * Holds every faction's land and applies brush strokes and claims to it.
 *
 * A stroke is applied in two layers. Its settled segments are committed to `held`; the
 * segment still attached to the pointer is laid over that afresh on each tick. A straight
 * drag is therefore one capsule however many mouse events it took.
 */
export class PaintEngine {
  private land: Region | null = null;
  private held = new Map<FactionId, Region>();
  private shown = new Map<FactionId, Region>();
  private stroke: Stroke | null = null;

  setLand(polygons: readonly Region[]): void {
    this.land = repairRegion(polygons);
  }

  setTerritory(id: FactionId, region: Region): void {
    if (region.length === 0) {
      this.held.delete(id);
      this.shown.delete(id);
    } else {
      this.held.set(id, region);
      this.shown.set(id, region);
    }
  }

  territory(id: FactionId): Region {
    return this.shown.get(id) ?? EMPTY_REGION;
  }

  beginStroke(options: StrokeOptions): void {
    this.endStroke();
    this.stroke = {
      options,
      path: new BrushPath(options.radiusKm),
      settledKm2: new Map(),
      reported: { gained: 0, lost: new Map() },
    };
  }

  /** Applies any number of queued pointer positions in one step. */
  paint(points: readonly Position[]): EngineUpdate {
    const { stroke } = this;
    if (!stroke) return { changed: new Map(), gainedKm2: 0, lostKm2: {} };
    const { options, path, settledKm2 } = stroke;
    const settled = path.push(points);
    if (settled.length > 0) {
      const mask = this.mask(settled, options);
      for (const [id, result] of this.apply(mask, options.factionId)) {
        this.hold(id, result.region);
        settledKm2.set(id, (settledKm2.get(id) ?? 0) + result.deltaKm2);
      }
    }
    const tail = path.tail();
    const live = tail
      ? this.apply(this.mask([tail], options), options.factionId)
      : new Map<FactionId, OverlayResult>();
    return this.report(live, options.factionId, settledKm2, stroke.reported);
  }

  /** Commits what the last tick showed. */
  endStroke(): void {
    if (!this.stroke) return;
    this.stroke = null;
    this.held = new Map(this.shown);
  }

  /** Gives an area to a faction, or to nobody, and takes it from everyone else. */
  assign(factionId: FactionId | null, area: readonly Region[]): EngineUpdate {
    this.endStroke();
    const results = this.apply(repairRegion(area), factionId);
    const update = this.report(results, factionId, new Map(), { gained: 0, lost: new Map() });
    this.held = new Map(this.shown);
    return update;
  }

  private mask(segments: readonly PathSegment[], options: StrokeOptions): Region {
    const swept = sweepPath(segments, options.radiusKm);
    if (!options.landOnly || !this.land) return swept;
    return combine(this.land, swept, "intersection").region;
  }

  /** The effect of a painted area on every faction, without committing it. */
  private apply(area: Region, factionId: FactionId | null): Map<FactionId, OverlayResult> {
    const results = new Map<FactionId, OverlayResult>();
    for (const [id, region] of this.held) {
      if (id !== factionId) results.set(id, combine(region, area, "difference"));
    }
    if (factionId !== null) {
      const own = this.held.get(factionId) ?? EMPTY_REGION;
      results.set(factionId, combine(own, area, "union"));
    }
    return results;
  }

  private hold(id: FactionId, region: Region): void {
    if (region.length === 0) this.held.delete(id);
    else this.held.set(id, region);
  }

  private report(
    live: ReadonlyMap<FactionId, OverlayResult>,
    factionId: FactionId | null,
    settledKm2: ReadonlyMap<FactionId, number>,
    reported: Ledger,
  ): EngineUpdate {
    const changed = new Map<FactionId, Region>();
    const lostKm2: Record<FactionId, number> = {};
    let gainedKm2 = 0;
    for (const id of new Set([...this.shown.keys(), ...live.keys()])) {
      const result = live.get(id);
      const region = result?.region ?? this.held.get(id) ?? EMPTY_REGION;
      if (!sameRegion(region, this.territory(id))) {
        changed.set(id, region);
        if (region.length === 0) this.shown.delete(id);
        else this.shown.set(id, region);
      }
      const total = (settledKm2.get(id) ?? 0) + (result?.deltaKm2 ?? 0);
      if (id === factionId) {
        gainedKm2 = Math.max(0, total - reported.gained);
        reported.gained += gainedKm2;
      } else {
        // Straightening the path can hand back a sliver, so only new losses count.
        const before = reported.lost.get(id) ?? 0;
        const lost = -total - before;
        if (lost > 1e-6) {
          lostKm2[id] = lost;
          reported.lost.set(id, before + lost);
        }
      }
    }
    return { changed, gainedKm2, lostKm2 };
  }
}
