import { counterSizePx, counterWidthEm, frontOffsetEm } from "@/components/map/markers/markerMath";
import { MARKER_ROTATION_LIMIT } from "@/lib/constants";
import { frontlineSidesAt } from "@/lib/geoOperations";
import { clamp } from "@/lib/utils";
import type { BattleStamp, LngLat, StampKind, TerritoryMap, TroopMarker } from "@/types/war";
import { type Grid, mercatorY } from "./grid";
import { type Frame, type Shot, pixelsPerUnit, toFrame } from "./shots";
import type { BattleSideInput } from "./types";
import type { WarSnapshot } from "./war";

/** Closest two pairs of counters may stand along the fronts, in px of the picture. */
const SPACING_PX = 150;
/** Ground between a front and its numbers, in ems: the units stand there. */
export const NUMBER_GAP = 1.2;
/** How far a front may move and still be the same one, so that its counters glide along. */
const FOLLOW_PX = 230;
const EDGE_PX = 34;
const EARTH_KM = 40_075;

/** A place where two sides face each other, halfway between their cells. */
export interface Contact {
  x: number;
  y: number;
  a: number;
  b: number;
}

export interface Axis extends Contact {
  id: string;
}

/** A disc of the picture that is taken. */
interface Spot {
  x: number;
  y: number;
  r: number;
}

export function findContacts(
  grid: Grid,
  { owner }: WarSnapshot,
  isActive: (side: number) => boolean,
): Contact[] {
  const contacts: Contact[] = [];
  for (let c = 0; c < grid.count; c += 1) {
    const side = owner[c]!;
    if (!isActive(side)) continue;
    // Right and down only: every pair of neighbours is looked at once.
    for (const n of [0, 2]) {
      const other = grid.neighbours[c * 8 + n]!;
      if (other === -1) continue;
      const enemy = owner[other]!;
      if (enemy === side || !isActive(enemy)) continue;
      contacts.push({
        x: (grid.centreX(c) + grid.centreX(other)) / 2,
        y: (grid.centreY(c) + grid.centreY(other)) / 2,
        a: Math.min(side, enemy),
        b: Math.max(side, enemy),
      });
    }
  }
  return contacts;
}

/** What is already in the picture, so that nothing is put on top of anything else. */
export class Layout {
  private readonly spots: Spot[] = [];

  constructor(
    private readonly shot: Shot,
    private readonly frame: Frame,
    /** Rows in the casualties panel, which covers the top left corner. */
    private readonly hudRows: number,
  ) {}

  get em(): number {
    return counterSizePx(this.frame.width, this.frame.height, this.shot.zoom);
  }

  at(x: number, y: number): [number, number] {
    return toFrame(this.shot, this.frame, x, y);
  }

  /** px in the picture back to Mercator units. */
  shift(x: number, y: number, dx: number, dy: number): [number, number] {
    const scale = pixelsPerUnit(this.shot.zoom);
    return [x + dx / scale, y + dy / scale];
  }

  /** `reach` is how far the thing at this point extends, on top of the margin. */
  isVisible(px: number, py: number, margin = EDGE_PX, reach = 0): boolean {
    const { width, height } = this.frame;
    const edge = margin + reach;
    if (px < edge || py < edge || px > width - edge || py > height - edge) return false;
    const unit = Math.min(height / 1080, width / 1000);
    const panel = { width: 330 * unit, height: (90 + 78 * this.hudRows) * unit };
    const apart = margin / 2 + reach;
    if (px < panel.width + apart && py < panel.height + apart) return false;
    if (px > width - 380 * unit - reach && py < 110 * unit + apart) return false;
    // The headline runs along the bottom.
    const aside = Math.abs(px - width / 2);
    return !(py > height - 146 * unit - reach && aside < 420 * unit + reach);
  }

  /** Whether all of it is in the picture, and none of it behind the panels. */
  shows(spots: readonly Spot[]): boolean {
    return spots.every((spot) => this.isVisible(spot.x, spot.y, 6, spot.r));
  }

  isFree(spots: readonly Spot[]): boolean {
    return spots.every((spot) =>
      this.spots.every(
        (other) => Math.hypot(spot.x - other.x, spot.y - other.y) > spot.r + other.r,
      ),
    );
  }

  take(spots: readonly Spot[]): void {
    this.spots.push(...spots);
  }
}

/** A counter as three discs along its length. */
function counterSpots(px: number, py: number, value: number, rotation: number, em: number): Spot[] {
  const half = (counterWidthEm(value) / 2) * em;
  const angle = (rotation * Math.PI) / 180;
  const r = em * 0.52;
  return [-1, 0, 1].map((end) => ({
    x: px + Math.cos(angle) * (half - r * 0.6) * end,
    y: py + Math.sin(angle) * (half - r * 0.6) * end,
    r,
  }));
}

/**
 * Chooses where along the fronts the counters stand. Places used in the keyframe
 * before are kept as long as their front is still about there.
 */
export function chooseAxes(
  contacts: readonly Contact[],
  previous: readonly Axis[],
  layout: Layout,
  focus: { x: number; y: number } | null,
  limit: number,
  newId: () => string,
): Axis[] {
  const visible = contacts
    .map((contact) => {
      const [px, py] = layout.at(contact.x, contact.y);
      return { contact, px, py };
    })
    .filter(({ px, py }) => layout.isVisible(px, py, EDGE_PX * 2));
  const chosen: { axis: Axis; px: number; py: number }[] = [];
  const isClear = (px: number, py: number, room: number) =>
    chosen.every((other) => Math.hypot(other.px - px, other.py - py) >= room);

  for (const axis of previous) {
    if (chosen.length >= limit) break;
    const [px, py] = layout.at(axis.x, axis.y);
    let best: (typeof visible)[number] | null = null;
    let least = FOLLOW_PX;
    for (const candidate of visible) {
      const { a, b } = candidate.contact;
      if (a !== axis.a || b !== axis.b) continue;
      const distance = Math.hypot(candidate.px - px, candidate.py - py);
      if (distance < least) {
        least = distance;
        best = candidate;
      }
    }
    if (best && isClear(best.px, best.py, SPACING_PX * 0.8)) {
      chosen.push({ axis: { ...best.contact, id: axis.id }, px: best.px, py: best.py });
    }
  }

  const target = focus && layout.at(focus.x, focus.y);
  while (chosen.length < limit) {
    let best: (typeof visible)[number] | null = null;
    let most = -Infinity;
    for (const candidate of visible) {
      const { px, py } = candidate;
      if (!isClear(px, py, SPACING_PX)) continue;
      const apart =
        chosen.length === 0 ? 0 : Math.min(...chosen.map((c) => Math.hypot(c.px - px, c.py - py)));
      const pull = target ? Math.hypot(target[0] - px, target[1] - py) : 0;
      const score = chosen.length === 0 ? -pull : Math.min(apart, SPACING_PX * 2.2) - pull * 0.25;
      if (score > most) {
        most = score;
        best = candidate;
      }
    }
    if (!best) break;
    chosen.push({ axis: { ...best.contact, id: newId() }, px: best.px, py: best.py });
  }
  return chosen.map(({ axis }) => axis);
}

/** A steady number in 0..1 for an id, so that an army keeps its share from shot to shot. */
function shareOf(id: string): number {
  let hash = 2166136261;
  for (const letter of id) hash = Math.imul(hash ^ letter.charCodeAt(0), 16777619);
  return ((hash >>> 8) & 0xffff) / 0xffff;
}

export function placeCounters(
  axes: readonly Axis[],
  sides: readonly BattleSideInput[],
  snapshot: WarSnapshot,
  territories: TerritoryMap,
  grid: Grid,
  shot: Shot,
  layout: Layout,
): TroopMarker[] {
  const weights = sides.map(() => 0);
  const weightOf = (axis: Axis, side: number) => 0.7 + 0.6 * shareOf(`${axis.id}-${side}`);
  for (const axis of axes) {
    weights[axis.a]! += weightOf(axis, axis.a);
    weights[axis.b]! += weightOf(axis, axis.b);
  }
  const troops: TroopMarker[] = [];
  const { em } = layout;

  for (const axis of axes) {
    const point = grid.toMapPoint(axis.x, axis.y);
    const kmPerPx = (EARTH_KM * Math.cos((point[1] * Math.PI) / 180)) / pixelsPerUnit(shot.zoom);
    const pair = {
      [sides[axis.a]!.id]: territories[sides[axis.a]!.id]!,
      [sides[axis.b]!.id]: territories[sides[axis.b]!.id]!,
    };
    const front = frontlineSidesAt(pair, point, kmPerPx * 90);
    if (!front || front.left === null || front.right === null) continue;
    const rotation = Math.round(clamp(front.angle, -MARKER_ROTATION_LIMIT, MARKER_ROTATION_LIMIT));
    const centreX = grid.worldX(front.nearest[0]);
    const centreY = mercatorY(front.nearest[1]);
    for (const [factionId, sign] of [
      [front.right, 1],
      [front.left, -1],
    ] as const) {
      const side = sides.findIndex((s) => s.id === factionId);
      const share = weightOf(axis, side) / Math.max(1e-6, weights[side]!);
      const value = Math.max(1, Math.round(snapshot.army[side]! * share * 0.92));
      const distance = frontOffsetEm(value, rotation, front.normal, NUMBER_GAP) * em * sign;
      const [x, y] = layout.shift(
        centreX,
        centreY,
        front.normal[0] * distance,
        front.normal[1] * distance,
      );
      const cell = grid.cellAt(x, y);
      // A counter must stand on its own ground: small pockets have no room for one.
      if (cell === -1 || snapshot.owner[cell] !== side) continue;
      const [px, py] = layout.at(x, y);
      const spots = counterSpots(px, py, value, rotation, em);
      if (!layout.shows(spots) || !layout.isFree(spots)) continue;
      layout.take(spots);
      troops.push({
        id: `${axis.id}-${side}`,
        factionId,
        position: roundPoint(grid.toMapPoint(x, y)),
        value,
        rotation,
        scale: 1,
      });
    }
  }
  return troops;
}

/** Whole armies at their capitals, for as long as nobody has met the enemy. */
export function placeArmies(
  seats: readonly { side: number; cell: number }[],
  sides: readonly BattleSideInput[],
  snapshot: WarSnapshot,
  grid: Grid,
  layout: Layout,
): TroopMarker[] {
  const { em } = layout;
  return seats.flatMap(({ side, cell }): TroopMarker[] => {
    const value = Math.round(snapshot.army[side]!);
    const x = grid.centreX(cell);
    const y = grid.centreY(cell);
    const [px, py] = layout.at(x, y);
    const spots = counterSpots(px, py, value, 0, em);
    if (!layout.shows(spots) || !layout.isFree(spots)) return [];
    layout.take(spots);
    return [
      {
        id: `army-${side}`,
        factionId: sides[side]!.id,
        position: roundPoint(grid.toMapPoint(x, y)),
        value,
        rotation: 0,
        scale: 1,
      },
    ];
  });
}

/** Adds a stamp unless its place is taken, trying a few spots right around it. */
export function placeStamp(
  stamps: BattleStamp[],
  stamp: { id: string; kind: StampKind; x: number; y: number; scale?: number },
  grid: Grid,
  layout: Layout,
): boolean {
  const r = layout.em * 0.72 * (stamp.scale ?? 1);
  const tries = [0, 1, 2, 3, 4, 5, 6].map((i) =>
    i === 0
      ? [0, 0]
      : [Math.cos((i * Math.PI) / 3) * r * 1.5, Math.sin((i * Math.PI) / 3) * r * 1.5],
  );
  for (const [dx = 0, dy = 0] of tries) {
    const [x, y] = layout.shift(stamp.x, stamp.y, dx, dy);
    const [px, py] = layout.at(x, y);
    const spots = [{ x: px, y: py, r }];
    if (!layout.isVisible(px, py) || !layout.isFree(spots)) continue;
    layout.take(spots);
    stamps.push({
      id: stamp.id,
      kind: stamp.kind,
      position: roundPoint(grid.toMapPoint(x, y)),
      rotation: 0,
      scale: stamp.scale ?? 1,
    });
    return true;
  }
  return false;
}

function roundPoint([lng, lat]: LngLat): LngLat {
  return [Number(lng.toFixed(5)), Number(lat.toFixed(5))];
}
