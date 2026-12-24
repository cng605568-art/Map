import type { Position } from "geojson";

/*
 * Files from other tools may draw land straight across the ±180° edge of the
 * map, with longitudes such as 190. The geometry engine only knows the range
 * -180..180, so such polygons are cut there and the outer part moves round.
 */

/** A closed ring (first point repeated), outer rings counter-clockwise, holes clockwise. */
type Ring = Position[];

/** Twice the enclosed area; positive when the ring runs counter-clockwise. */
export function windingOf(ring: Ring): number {
  const [originX = 0, originY = 0] = ring[0] ?? [];
  let sum = 0;
  for (let i = 1; i < ring.length; i++) {
    const [ax = 0, ay = 0] = ring[i - 1] ?? [];
    const [bx = 0, by = 0] = ring[i] ?? [];
    sum += (ax - originX) * (by - originY) - (bx - originX) * (ay - originY);
  }
  return sum;
}

function ringContains(ring: Ring, [x = 0, y = 0]: Position): boolean {
  let inside = false;
  for (let i = 1; i < ring.length; i++) {
    const [ax = 0, ay = 0] = ring[i - 1] ?? [];
    const [bx = 0, by = 0] = ring[i] ?? [];
    if (ay > y !== by > y && x < ax + ((bx - ax) * (y - ay)) / (by - ay)) inside = !inside;
  }
  return inside;
}

function samePoint(a: Position | undefined, b: Position | undefined): boolean {
  return a !== undefined && b !== undefined && a[0] === b[0] && a[1] === b[1];
}

/** Closed, without repeated points; null when nothing with an area is left. */
function tidy(points: Position[]): Ring | null {
  const ring = points.filter((point, i) => i === 0 || !samePoint(point, points[i - 1]));
  const [first] = ring;
  if (first && !samePoint(first, ring[ring.length - 1])) ring.push([...first]);
  return ring.length >= 4 && Math.abs(windingOf(ring)) > 1e-12 ? ring : null;
}

/** A stretch of border on the kept side, from one crossing of the line to the next. */
interface Chain {
  points: Position[];
  /** Latitudes where it comes in over the line, and where it leaves again. */
  start: number;
  end: number;
}

/** The part of a polygon on one side of the meridian `edge`, as separate polygons. */
function keepSide(polygon: Ring[], edge: number, side: "west" | "east"): Ring[][] {
  const isKept = ([x = 0]: Position) => (side === "west" ? x <= edge : x > edge);
  const outers: Ring[] = [];
  const holes: Ring[] = [];
  const chains: Chain[] = [];

  polygon.forEach((ring, index) => {
    const open = ring.slice(0, -1);
    const first = open.findIndex((point, i) => {
      const before = open[(i + open.length - 1) % open.length];
      return isKept(point) && before !== undefined && !isKept(before);
    });
    if (first === -1) {
      if (open.every(isKept)) (index === 0 ? outers : holes).push(ring);
      return;
    }
    // Starting on a crossing means that no chain is still open at the end.
    let chain: Chain | null = null;
    for (let n = 0; n < open.length; n++) {
      const before = open[(first + n + open.length - 1) % open.length] ?? [];
      const here = open[(first + n) % open.length] ?? [];
      if (isKept(before) !== isKept(here)) {
        const [ax = 0, ay = 0] = before;
        const [bx = 0, by = 0] = here;
        const latitude = ay + ((by - ay) * (edge - ax)) / (bx - ax);
        if (chain) {
          chain.points.push([edge, latitude]);
          chain.end = latitude;
          chain = null;
        } else {
          chain = { points: [[edge, latitude]], start: latitude, end: latitude };
          chains.push(chain);
        }
      }
      chain?.points.push(here);
    }
  });

  /*
   * Along the line, land lies between every first and second crossing. With land
   * always on a border's left, one of the two is an end and the other a start.
   */
  const crossings = chains
    .flatMap((chain) => [
      { chain, latitude: chain.start, isStart: true },
      { chain, latitude: chain.end, isStart: false },
    ])
    .sort((a, b) => a.latitude - b.latitude);
  const nextOf = new Map<Chain, Chain>();
  for (let i = 0; i + 1 < crossings.length; i += 2) {
    const [a, b] = [crossings[i], crossings[i + 1]];
    if (!a || !b) continue;
    if (a.isStart) nextOf.set(b.chain, a.chain);
    else nextOf.set(a.chain, b.chain);
  }
  const used = new Set<Chain>();
  for (const chain of chains) {
    const points: Position[] = [];
    for (let at: Chain | undefined = chain; at && !used.has(at); at = nextOf.get(at)) {
      used.add(at);
      points.push(...at.points);
    }
    const ring = tidy(points);
    if (ring) outers.push(ring);
  }

  return outers.map((outer) => [
    outer,
    ...holes.filter((hole) => outers.length === 1 || ringContains(outer, hole[0] ?? [])),
  ]);
}

function shift(polygon: Ring[], degrees: number): Ring[] {
  return polygon.map((ring) => ring.map(([lng = 0, lat = 0]) => [lng + degrees, lat]));
}

/**
 * Brings a polygon into -180..180, cut along that edge where it runs across.
 * Accepts up to one extra world either way. Untouched polygons come back as they are.
 */
export function wrapPolygon(polygon: Ring[]): Ring[][] {
  const [outer = []] = polygon;
  let west = Infinity;
  let east = -Infinity;
  for (const [lng = 0] of outer) {
    west = Math.min(west, lng);
    east = Math.max(east, lng);
  }
  if (west >= -180 && east <= 180) return [polygon];
  if (west >= 180) return wrapPolygon(shift(polygon, -360));
  if (east <= -180) return wrapPolygon(shift(polygon, 360));
  const edge = east > 180 ? 180 : -180;
  return (["west", "east"] as const).flatMap((side) =>
    keepSide(polygon, edge, side).flatMap((part) => {
      const [ring = []] = part;
      const middle = ring.reduce((sum, [lng = 0]) => sum + lng, 0) / Math.max(1, ring.length);
      if (middle > 180) return wrapPolygon(shift(part, -360));
      if (middle < -180) return wrapPolygon(shift(part, 360));
      return wrapPolygon(part);
    }),
  );
}
