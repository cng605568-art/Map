import type { Position } from "geojson";
import { getGeoClient } from "@/lib/geoClient";
import { useWarStore } from "@/store/warStore";
import type { StrokeOptions, StrokeSession } from "@/types/war";
import { enqueueEdit } from "./editQueue";

/**
 * A run of points painted with one set of options. A single drag becomes
 * several segments when Shift, the radius or the faction changes on the way.
 */
interface Segment {
  options: StrokeOptions;
  /** The project it is painted on. Another one may open before its turn comes. */
  epoch: number;
  /** Points waiting for the session to open. */
  buffer: Position[];
  session: StrokeSession | null;
  last: Position | null;
  opensStroke: boolean;
  endsStroke: boolean;
  closed: Promise<void>;
  close: () => void;
}

function sameOptions(a: StrokeOptions, b: StrokeOptions): boolean {
  return a.factionId === b.factionId && a.radiusKm === b.radiusKm && a.landOnly === b.landOnly;
}

/**
 * Feeds the geometry engine one segment at a time. A stroke begun while the
 * engine is still finishing the previous one is buffered, so every segment
 * starts from the territories its predecessor left behind.
 */
export class StrokeQueue {
  private current: Segment | null = null;

  begin(options: StrokeOptions, point: Position): void {
    this.end();
    this.open(options, true, useWarStore.getState().projectEpoch);
    this.push([point]);
  }

  extend(options: StrokeOptions, points: Position[]): void {
    const segment = this.current;
    if (!segment || points.length === 0) return;
    if (!sameOptions(options, segment.options)) {
      const from = segment.last;
      segment.close();
      this.open(options, false, segment.epoch);
      // Carries the last point over, so the paint stays continuous.
      if (from) this.push([from]);
    }
    this.push(points);
  }

  end(): void {
    const segment = this.current;
    if (!segment) return;
    segment.endsStroke = true;
    segment.close();
    this.current = null;
  }

  private open(options: StrokeOptions, opensStroke: boolean, epoch: number): void {
    let close: () => void = () => undefined;
    const closed = new Promise<void>((resolve) => {
      close = resolve;
    });
    const segment: Segment = {
      options,
      epoch,
      buffer: [],
      session: null,
      last: null,
      opensStroke,
      endsStroke: false,
      closed,
      close,
    };
    this.current = segment;
    enqueueEdit(() => run(segment));
  }

  private push(points: Position[]): void {
    const segment = this.current;
    if (!segment) return;
    segment.last = points[points.length - 1] ?? segment.last;
    if (segment.session) segment.session.extend(points);
    else segment.buffer.push(...points);
  }
}

async function run(segment: Segment): Promise<void> {
  const { options, epoch } = segment;
  const isCurrent = () => useWarStore.getState().projectEpoch === epoch;
  if (!isCurrent()) return;
  if (segment.opensStroke) useWarStore.getState().beginStroke();
  try {
    let expected = useWarStore.getState().scene.territories;
    let detached = false;
    const session = getGeoClient().beginStroke(expected, options, (update) => {
      const state = useWarStore.getState();
      // Another project or keyframe was opened mid-stroke: this paint is not for it.
      if (!isCurrent() || state.scene.territories !== expected) detached = true;
      if (detached) return;
      state.applyTerritoryUpdate(update, options.factionId);
      expected = useWarStore.getState().scene.territories;
    });
    if (segment.buffer.length > 0) session.extend(segment.buffer);
    segment.session = session;
    await segment.closed;
    await session.end();
  } catch {
    useWarStore.getState().toast("error", "That stroke could not be applied. Try painting it again.");
    await segment.closed;
  } finally {
    if (segment.endsStroke && isCurrent()) useWarStore.getState().endStroke();
  }
}
