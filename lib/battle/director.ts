import { EMPTY_SCENE, countryFlag } from "@/lib/constants";
import { formatSceneDate } from "@/lib/interpolate";
import { clamp } from "@/lib/utils";
import type {
  BattleStamp,
  Faction,
  Flag,
  Headline,
  Keyframe,
  Scene,
  StampKind,
  TerritoryMap,
  TroopMarker,
} from "@/types/war";
import type { WarFilm } from "@/lib/conquest/types";
import { BorderKeeper } from "./borders";
import { filmLand } from "./film";
import { Grid } from "./grid";
import {
  type Axis,
  type Contact,
  Layout,
  chooseAxes,
  findContacts,
  placeArmies,
  placeCounters,
  placeStamp,
} from "./markers";
import { createRandom } from "./random";
import { type Theatre, planShots, toPose } from "./shots";
import type { BattleCountry, BattleRequest, BattleResult, LogEntry, WarEventKind } from "./types";
import { type Staged, TrackMaker } from "./tracks";
import { type War, type WarEvent, type WarSnapshot, WarSimulation } from "./war";

/** Rough length of one move of the fronts on screen. */
const SEGMENT_MS = 2100;
const MIN_SEGMENTS = 3;
const MAX_STAMPS = 5;
/** Ticks a typical war between neighbours lasts, for turning ticks into days. */
const TYPICAL_TICKS = 230;

/** Which news makes the headline when a lot happens at once. */
const NEWSWORTH: Record<WarEventKind, number> = {
  victory: 6,
  defeat: 5,
  surrender: 4,
  capital: 3,
  landing: 2,
  push: 1,
  start: 0,
};

const AMBIENT: readonly StampKind[] = [
  "clash",
  "artillery",
  "infantry",
  "aircraft",
  "clash",
  "tank",
];

function flagOf(country: BattleCountry): Flag {
  return country.iso2
    ? countryFlag(country.iso2, country.name)
    : { id: `flag-${country.id}`, label: country.name, code: null, src: null };
}

/**
 * Picks the moments that become keyframes. Quiet stretches are shortened and busy
 * ones get more room, so that something moves in every shot.
 */
function pickMoments(snapshots: readonly WarSnapshot[], seconds: number): number[] {
  const last = snapshots.length - 1;
  const pace = [0];
  let total = 0;
  const changes = snapshots.map((snapshot, i) => {
    const before = snapshots[i - 1];
    if (!before) return 0;
    let changed = 0;
    for (let c = 0; c < snapshot.owner.length; c += 1) {
      if (snapshot.owner[c] !== before.owner[c]) changed += 1;
    }
    return changed;
  });
  const average = changes.reduce((sum, value) => sum + value, 0) / Math.max(1, last) || 1;
  for (let i = 1; i <= last; i += 1) {
    total += 0.55 + 0.45 * Math.min(4, changes[i]! / average);
    pace.push(total);
  }
  const segments = clamp(
    Math.round((seconds * 1000) / SEGMENT_MS),
    MIN_SEGMENTS,
    Math.max(1, last),
  );
  const moments = [0];
  let at = 0;
  for (let k = 1; k < segments; k += 1) {
    while (at < last && pace[at]! < (total * k) / segments) at += 1;
    if (at > moments[moments.length - 1]! && at < last) moments.push(at);
  }
  moments.push(last);
  return moments;
}

function changedCells(a: WarSnapshot, b: WarSnapshot): number[] {
  const cells: number[] = [];
  for (let c = 0; c < a.owner.length; c += 1) if (a.owner[c] !== b.owner[c]) cells.push(c);
  return cells;
}

class Director {
  private readonly countries: BattleCountry[];
  private readonly sideOfCountry: number[];
  private readonly isDuel: boolean;
  private readonly moments: number[];
  private readonly days: number;
  private readonly startDay: number;

  constructor(
    private readonly request: BattleRequest,
    private readonly grid: Grid,
    private readonly war: War,
    private readonly isLand: (lng: number, lat: number) => boolean,
  ) {
    this.countries = request.sides.flatMap((side) => side.countries);
    this.sideOfCountry = request.sides.flatMap((side, s) => side.countries.map(() => s));
    this.isDuel = request.sides.every((side) => side.countries.length === 1);
    this.moments = pickMoments(war.snapshots, request.seconds);
    this.startDay = request.startDay;
    const kmAcross = grid.cell * 40_075 * 0.7;
    const size = Math.sqrt(grid.count) * kmAcross;
    this.days = clamp(Math.round((size * 0.16 * this.lastTick) / TYPICAL_TICKS), 3, 2600);
  }

  private get lastTick(): number {
    return this.war.snapshots[this.war.snapshots.length - 1]!.tick;
  }

  private snapshotAt(keyframe: number): WarSnapshot {
    return this.war.snapshots[this.moments[keyframe]!]!;
  }

  private dateAt(tick: number): string {
    const day = this.startDay + Math.round((this.days * tick) / Math.max(1, this.lastTick));
    return formatSceneDate(day, "Nov 18, 1939");
  }

  /* ---------------------------------------------------------------- */
  /* News                                                              */
  /* ---------------------------------------------------------------- */

  private nameOf(side: number): string {
    const { countries, name } = this.request.sides[side]!;
    return countries.length === 1 ? countries[0]!.name : name;
  }

  private leaderFlag(side: number): Flag {
    return flagOf(this.request.sides[side]!.countries[0]!);
  }

  private describe(event: WarEvent): Headline {
    const country = this.countries[event.country];
    const actor = this.nameOf(event.side);
    const seat = country?.seat.name ?? null;
    const capital = seat ?? `The capital of ${country?.name ?? ""}`;
    switch (event.kind) {
      case "start": {
        const [a, b] = this.request.sides;
        const text =
          this.isDuel && a && b
            ? `${this.nameOf(0)} and ${this.nameOf(1)} go to war`
            : "War breaks out";
        return { text, flag: null };
      }
      case "push": {
        const target = this.countries[event.target];
        const goal = target?.seat.name ?? target?.name ?? "the interior";
        // Whoever has been losing ground is not advancing but hitting back.
        const isLosing = this.landAt(event.tick, event.side) < this.landAt(0, event.side) * 0.97;
        return {
          text: isLosing ? `${actor} counterattacks` : `${actor} pushes towards ${goal}`,
          flag: this.leaderFlag(event.side),
        };
      }
      case "landing": {
        const isHome = event.side === this.sideOfCountry[event.country];
        return {
          text: !isHome
            ? `${actor} lands in ${country?.name ?? "enemy land"}`
            : country && country.name !== actor
              ? `${actor} strikes back in ${country.name}`
              : `${actor} strikes back at home`,
          flag: this.leaderFlag(event.side),
        };
      }
      case "capital": {
        const isHome = event.side === this.sideOfCountry[event.country];
        return {
          text: isHome
            ? `${actor} retakes ${seat ?? "its capital"}`
            : `${capital} falls to ${actor}`,
          flag: this.leaderFlag(event.side),
        };
      }
      case "surrender":
        return { text: `${country?.name} surrenders`, flag: country ? flagOf(country) : null };
      case "defeat":
        return { text: `${actor} is defeated`, flag: this.leaderFlag(event.side) };
      case "victory":
        return { text: `${actor} wins the war`, flag: this.leaderFlag(event.side) };
    }
  }

  private landAt(tick: number, side: number): number {
    const { snapshots } = this.war;
    const snapshot = snapshots.find((s) => s.tick >= tick) ?? snapshots[snapshots.length - 1]!;
    return shareHeld(snapshot, side);
  }

  /** Timeline position of a tick. */
  private positionOf(tick: number): number {
    for (let k = 1; k < this.moments.length; k += 1) {
      const from = this.snapshotAt(k - 1).tick;
      const to = this.snapshotAt(k).tick;
      if (tick <= to) return k - 1 + clamp((tick - from) / Math.max(1, to - from), 0, 1);
    }
    return this.moments.length - 1;
  }

  private writeLog(): LogEntry[] {
    return this.war.events.flatMap((event): LogEntry[] => {
      // Only the pushes that made the headlines, or they bury everything else.
      if (event.kind === "push" && !this.headlined.has(event)) return [];
      const position = this.positionOf(event.tick);
      const { text, flag } = this.describe(event);
      return [{ position, date: this.dateAt(event.tick), kind: event.kind, text, flag }];
    });
  }

  /** One line per keyframe at most. Advances only make the news when they are new. */
  private readonly headlined = new Set<WarEvent>();

  private writeHeadlines(theatres: readonly Theatre[]): (Headline | null)[] {
    let quietSince = 0;
    let lastPush = "";
    let previous = "";
    return this.moments.map((_, k) => {
      if (k === 0) return this.describe(this.war.events[0]!);
      const { landmass } = theatres[k]!;
      const isInShot = ({ cell }: WarEvent) =>
        landmass === -1 || cell === -1 || this.war.landmass[cell] === landmass;
      // Lesser news from another continent would only puzzle whoever is watching.
      const top = this.newsIn(k)
        .filter((event) => isInShot(event) || NEWSWORTH[event.kind] >= NEWSWORTH.surrender)
        .sort((a, b) => NEWSWORTH[b.kind] - NEWSWORTH[a.kind])[0];
      if (!top) return null;
      const headline = this.describe(top);
      if (headline.text === previous) return null;
      if (top.kind === "push") {
        if (k - quietSince < 3 || headline.text === lastPush) return null;
        lastPush = headline.text;
      }
      quietSince = k;
      this.headlined.add(top);
      previous = headline.text;
      return headline;
    });
  }

  /** What happened since the keyframe before. */
  private newsIn(keyframe: number): WarEvent[] {
    if (keyframe < 1 || keyframe >= this.moments.length) return [];
    const from = this.snapshotAt(keyframe - 1).tick;
    const to = this.snapshotAt(keyframe).tick;
    return this.war.events.filter((event) => event.tick > from && event.tick <= to);
  }

  /* ---------------------------------------------------------------- */
  /* Picture                                                           */
  /* ---------------------------------------------------------------- */

  private isActive(snapshot: WarSnapshot): (side: number) => boolean {
    const active = this.request.sides.map((_, s) =>
      snapshot.fighting.some((fights, i) => fights && this.sideOfCountry[i] === s),
    );
    return (side) => active[side] ?? false;
  }

  /** Whether the way from one cell to another leads over water and never over neutral land. */
  private isSeaRoute(from: number, to: number): boolean {
    const { grid } = this;
    let water = 0;
    for (let i = 1; i < 12; i += 1) {
      const x = grid.centreX(from) + ((grid.centreX(to) - grid.centreX(from)) * i) / 12;
      const y = grid.centreY(from) + ((grid.centreY(to) - grid.centreY(from)) * i) / 12;
      if (grid.cellAt(x, y) === -1 && !this.isLand(...grid.toMapPoint(x, y))) water += 1;
    }
    return water >= 6;
  }

  private stampsAt(
    keyframe: number,
    layout: Layout,
    contacts: readonly Contact[],
    axes: readonly Axis[],
  ): BattleStamp[] {
    const { grid, war } = this;
    const stamps: BattleStamp[] = [];
    const add = (id: string, kind: StampKind, x: number, y: number, scale?: number) => {
      if (stamps.length < MAX_STAMPS && !stamps.some((stamp) => stamp.id === id)) {
        placeStamp(stamps, { id, kind, x, y, scale }, grid, layout);
      }
    };
    const idOf = (event: WarEvent) => war.events.indexOf(event);

    // Capitals burn in the shot in which they fall, and smoulder through the next.
    for (const [k, scale] of [
      [keyframe, 1.2],
      [keyframe - 1, 0.85],
    ] as const) {
      for (const event of this.newsIn(k)) {
        if (event.kind !== "capital") continue;
        add(
          `capital-${idOf(event)}`,
          "explosion",
          grid.centreX(event.cell),
          grid.centreY(event.cell),
          scale,
        );
      }
    }
    // Fleets set out one shot early, so that they are seen crossing.
    for (const [k, share] of [
      [keyframe + 1, 0.42],
      [keyframe, 0.86],
    ] as const) {
      for (const event of this.newsIn(k)) {
        if (event.kind !== "landing") continue;
        const x =
          grid.centreX(event.from) + (grid.centreX(event.cell) - grid.centreX(event.from)) * share;
        const y =
          grid.centreY(event.from) + (grid.centreY(event.cell) - grid.centreY(event.from)) * share;
        const kind = this.isSeaRoute(event.from, event.cell) ? "ship" : "aircraft";
        add(`landing-${idOf(event)}`, kind, x, y);
      }
    }
    for (const event of [...this.newsIn(keyframe), ...this.newsIn(keyframe + 1)]) {
      if (event.kind !== "push") continue;
      const x = grid.centreX(event.cell);
      const y = grid.centreY(event.cell);
      const near = nearest(contacts, x, y);
      if (near) add(`push-${idOf(event)}`, "tank", near.x, near.y);
      break;
    }
    // Something is always going on between the counters.
    axes.forEach((axis, i) => {
      if (i >= 2 || stamps.length >= 4) return;
      const [px, py] = layout.at(axis.x, axis.y);
      const spot = contacts.find((contact) => {
        const [x, y] = layout.at(contact.x, contact.y);
        const apart = Math.hypot(x - px, y - py);
        return contact.a === axis.a && contact.b === axis.b && apart > 95 && apart < 210;
      });
      if (!spot) return;
      const number = Number(axis.id.slice(5));
      const kind = AMBIENT[(number * 5 + Math.floor(keyframe / 3)) % AMBIENT.length]!;
      add(`action-${axis.id}-${Math.floor(keyframe / 3)}`, kind, spot.x, spot.y, 0.9);
    });
    return stamps;
  }

  compose(): BattleResult {
    const { grid, war, request, moments } = this;
    const { sides, frame } = request;
    const last = moments.length - 1;
    const borders = new BorderKeeper(grid, sides, this.snapshotAt(0).owner);

    const contactsAt = moments.map((_, k) => {
      const snapshot = this.snapshotAt(k);
      return findContacts(grid, snapshot, this.isActive(snapshot));
    });
    const changesAt = moments.map((_, k) =>
      k < last ? changedCells(this.snapshotAt(k), this.snapshotAt(k + 1)) : [],
    );
    const activeAt = moments.map((_, k) => {
      const cells = [...(changesAt[k - 1] ?? []), ...changesAt[k]!];
      for (const { x, y } of contactsAt[k]!) {
        const cell = grid.cellAt(x, y);
        if (cell !== -1) cells.push(cell);
      }
      return cells;
    });
    const newsAt = moments.map((_, k) =>
      this.newsIn(k)
        .filter((event) => event.cell !== -1)
        .map((event) => ({ cell: event.cell, weight: NEWSWORTH[event.kind] })),
    );
    const theatres = planShots(grid, war, activeAt, newsAt, frame);

    const limit = Math.min(this.isDuel ? 3 : 4, frame.height > frame.width ? 3 : 4);
    const transitionMs = clamp((request.seconds * 1000) / last, 1500, 3600);
    let axes: Axis[] = [];
    let axisCount = 0;
    let territories: TerritoryMap = borders.territories();

    const stages: Staged[] = [];
    const headlines = this.writeHeadlines(theatres);
    const keyframes = moments.map((_, k): Keyframe => {
      const snapshot = this.snapshotAt(k);
      if (k > 0) {
        borders.update(snapshot.owner);
        territories = borders.territories();
      }
      const { shot } = theatres[k]!;
      const layout = new Layout(shot, frame, sides.length);
      const contacts = contactsAt[k]!;
      const troops: TroopMarker[] = [];
      if (k < last) {
        axes = chooseAxes(contacts, axes, layout, middleOf(grid, changesAt[k]!), limit, () => {
          axisCount += 1;
          return `front${axisCount}`;
        });
        troops.push(...placeCounters(axes, sides, snapshot, territories, grid, shot, layout));
        if (troops.length === 0) {
          const isActive = this.isActive(snapshot);
          const seats = sides
            .map((side, s) => ({ side: s, cell: this.seatOf(side.countries[0]!) }))
            .filter(({ side, cell }) => isActive(side) && snapshot.owner[cell] === side);
          troops.push(...placeArmies(seats, sides, snapshot, grid, layout));
        }
      }
      const stamps = k < last ? this.stampsAt(k, layout, contacts, axes) : [];
      stages.push({ axes: k < last ? axes : [], troops, stamps, shot });
      return {
        id: `battle-${k}`,
        scene: {
          ...EMPTY_SCENE,
          date: this.dateAt(snapshot.tick),
          territories,
          casualties: Object.fromEntries(
            sides.map((side, s) => [side.id, Math.round(snapshot.losses[s]!)]),
          ),
          allies: this.alliesAt(snapshot),
          troops,
          stamps,
          headline: headlines[k] ?? null,
        } satisfies Scene,
        camera: toPose(shot, grid),
        transitionMs: Math.round(transitionMs),
      };
    });

    const ticks = moments.map((_, k) => this.snapshotAt(k).tick);
    const tracks = new TrackMaker(grid, war, ticks, stages, frame, sides.length);
    const film: WarFilm = {
      ...filmLand(grid, war, sides),
      seconds: (transitionMs * last) / 1000,
      ticks,
      shots: theatres.map(({ shot }) => [shot.x + grid.west / 360 + 0.5, shot.y, shot.zoom]),
      troops: tracks.troops(),
      stamps: tracks.stamps(),
    };

    return {
      factions: this.factions(),
      scene: keyframes[0]!.scene,
      keyframes,
      film,
      log: this.writeLog(),
      outcome: {
        winnerId: sides[war.winner]!.id,
        days: this.days,
        sides: sides.map((side, s) => ({
          id: side.id,
          casualties: Math.round(this.snapshotAt(last).losses[s]!),
          land: moments.map((_, k) => shareHeld(this.snapshotAt(k), s)),
          surrendered: side.countries
            .filter((country) => !this.snapshotAt(last).fighting[this.countries.indexOf(country)])
            .map((country) => country.id),
        })),
      },
    };
  }

  private seatOf(country: BattleCountry): number {
    return this.war.seats[this.countries.indexOf(country)]!;
  }

  private alliesAt(snapshot: WarSnapshot): Record<string, Flag[]> {
    return Object.fromEntries(
      this.request.sides.map((side) => [
        side.id,
        side.countries
          .slice(1)
          .filter((country) => snapshot.fighting[this.countries.indexOf(country)])
          .map(flagOf),
      ]),
    );
  }

  private factions(): Faction[] {
    return this.request.sides.map((side, s) => ({
      id: side.id,
      name: this.nameOf(s),
      fill: side.fill,
      border: side.border,
      flag: this.leaderFlag(s),
      overlordId: null,
      hudVisible: true,
    }));
  }
}

function shareHeld(snapshot: WarSnapshot, side: number): number {
  let held = 0;
  for (const owner of snapshot.owner) if (owner === side) held += 1;
  return held / Math.max(1, snapshot.owner.length);
}

function nearest(contacts: readonly Contact[], x: number, y: number): Contact | null {
  let best: Contact | null = null;
  let least = Infinity;
  for (const contact of contacts) {
    const distance = Math.hypot(contact.x - x, contact.y - y);
    if (distance < least) {
      least = distance;
      best = contact;
    }
  }
  return best;
}

function middleOf(grid: Grid, cells: readonly number[]): { x: number; y: number } | null {
  if (cells.length === 0) return null;
  let x = 0;
  let y = 0;
  for (const c of cells) {
    x += grid.centreX(c);
    y += grid.centreY(c);
  }
  return { x: x / cells.length, y: y / cells.length };
}

/** Fights a whole war and films it. Pure: the same request always gives the same result. */
export function runBattle(
  request: BattleRequest,
  isLand: (lng: number, lat: number) => boolean,
): BattleResult {
  const seed = Math.floor(createRandom(request.seed)() * 0xffffffff);
  const grid = new Grid(request.sides, isLand);
  const war = new WarSimulation(grid, request.sides, request.balance, seed).run();
  return new Director(request, grid, war, isLand).compose();
}
