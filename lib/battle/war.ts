import { clamp } from "@/lib/utils";
import type { Grid } from "./grid";
import { createRandom, Noise, type Random } from "./random";
import type { BattleBalance, BattleSideInput, WarEventKind } from "./types";

/*
 * The war itself, on cells. Fronts move by local pressure: troops against troops,
 * lifted by offensives and nudged by slow noise. Nothing is scripted, but losses,
 * lost land and time all feed back, so somebody always wins.
 */

/** Ticks between two saved states. */
const SNAPSHOT_EVERY = 2;
const MAX_TICKS = 900;
/** Islands smaller than this share of their country are not worth a landing of their own. */
const SATELLITE_SHARE = 0.03;
/** A country fights on for at least this long after losing its capital. */
const SHOCK_TICKS = 11;
/** How long the winner takes to march through a country that has given up. */
const COLLAPSE_TICKS = 13;
/** How far fortune can swing a side's fighting value, as the spread of its logarithm. */
const FORTUNE = 0.2;

/** From here on, whoever is ahead pulls away faster and faster. */
const EXHAUSTION_TICK = 230;

export interface WarEvent {
  tick: number;
  kind: WarEventKind;
  /** Who did it. */
  side: number;
  /** The country it is about: the one that landed, lost its capital or gave up. */
  country: number;
  /** Where, as a cell, or -1. */
  cell: number;
  /** For a landing: the cell it set out from. */
  from: number;
  /** For a push: whose capital it heads for. */
  target: number;
}

export interface WarSnapshot {
  tick: number;
  /** Side holding each cell. */
  owner: Uint8Array;
  /** Troops in the field, per side. */
  army: number[];
  /** Losses so far, per side. */
  losses: number[];
  /** Whether each country is still fighting. */
  fighting: boolean[];
}

/** One cell changing hands. */
export interface CellFlip {
  tick: number;
  cell: number;
  from: number;
  to: number;
}

export interface War {
  snapshots: WarSnapshot[];
  /** Every change of hands, in order. */
  flips: CellFlip[];
  events: WarEvent[];
  winner: number;
  /** Capital of each country, as a cell. */
  seats: number[];
  /** Which connected piece of land each cell belongs to. */
  landmass: Int32Array;
}

interface Offensive {
  /** Supplied by sea or air, so that it can hold out alone for a while. */
  isLanding: boolean;
  side: number;
  against: number;
  /** The capital it is after. */
  target: number;
  cell: number;
  /** Where it is heading, as a unit vector. */
  dx: number;
  dy: number;
  radius: number;
  strength: number;
  until: number;
}

interface CountryState {
  side: number;
  seat: number;
  size: number;
  troops: number;
  fighting: boolean;
  seatLost: boolean;
  /** Tick at which the capital was last lost. */
  lostAt: number;
}

export function sizeArmies(
  sides: readonly BattleSideInput[],
  balance: BattleBalance,
): number[] {
  const totals = sides.map((side) => side.countries.reduce((sum, c) => sum + c.troops, 0));
  if (balance === "real") return totals;
  const mean = totals.reduce((sum, value) => sum + value, 0) / Math.max(1, totals.length);
  return totals.map(() => Math.round(mean));
}

export class WarSimulation {
  private readonly random: Random;
  private readonly noise: Noise;
  private readonly owner: Uint8Array;
  private readonly progress: Float32Array;
  /** Rivers, hills, cities: how easily each cell gives way. Never the same twice. */
  private readonly ground: Float32Array;
  /** 1 for land without a way home: whoever stands there runs out of everything. */
  private readonly cutOff: Uint8Array;
  /** Tick at which a cell of a beaten country changes hands, and to whom. */
  private readonly fallsAt: Int32Array;
  private readonly fallsTo: Uint8Array;
  private readonly countries: CountryState[];
  private readonly army: number[];
  private readonly startArmy: number[];
  private readonly losses: number[];
  private readonly alive: boolean[];
  /** Troops standing on one cell at the start, per side. */
  private readonly density: number[];
  private readonly landmass: Int32Array;
  private readonly landmassSize: number[];
  /** Small islands go wherever a cell on their country's mainland goes. */
  private readonly satelliteOf: Int32Array;
  private readonly homeCells: number[];
  /** Leadership, morale, weather: drifts slowly, as the logarithm of a factor. */
  private readonly fortune: number[];
  private offensives: Offensive[] = [];
  private nextOffensive: number[];
  private nextLanding = 6;
  /** Crossings tried so far, by side and landmass. */
  private readonly attempts = new Map<string, number>();
  private tick = 0;
  private readonly events: WarEvent[] = [];
  private readonly snapshots: WarSnapshot[] = [];
  private readonly flips: CellFlip[] = [];
  /** Owners as of the last tick that was looked at. */
  private readonly seen: Uint8Array;

  constructor(
    private readonly grid: Grid,
    sides: readonly BattleSideInput[],
    balance: BattleBalance,
    seed: number,
  ) {
    this.random = createRandom(seed);
    this.noise = new Noise(this.random);
    const { count } = grid;
    this.owner = new Uint8Array(count);
    this.progress = new Float32Array(count);
    this.ground = new Float32Array(count);
    for (let c = 0; c < count; c += 1) {
      const x = grid.column[c]!;
      const y = grid.row[c]!;
      const rough =
        this.noise.at(x / 9 + 71, y / 9 + 13, 0.5) + 0.8 * this.noise.at(x / 3.4 + 7, y / 3.4 + 91, 0.5);
      // Along valleys and motorways it goes much faster: that is where breakthroughs happen.
      const road = 1 - Math.abs(this.noise.at(x / 8 + 23, y / 8 + 57, 0.5)) * 5;
      this.ground[c] = clamp(Math.exp(rough * 1.05) * (1 + 1.5 * Math.max(0, road)), 0.22, 3.4);
    }
    this.cutOff = new Uint8Array(count);
    this.fallsAt = new Int32Array(count).fill(-1);
    this.fallsTo = new Uint8Array(count);
    this.startArmy = sizeArmies(sides, balance);
    this.army = [...this.startArmy];
    this.losses = sides.map(() => 0);
    this.alive = sides.map(() => true);
    this.nextOffensive = sides.map(() => 2 + Math.floor(this.random() * 14));

    this.countries = sides.flatMap((side, s) => {
      const total = side.countries.reduce((sum, c) => sum + c.troops, 0) || 1;
      return side.countries.map((country) => ({
        side: s,
        seat: -1,
        size: 0,
        troops: (country.troops / total) * this.startArmy[s]!,
        fighting: true,
        seatLost: false,
        lostAt: 0,
      }));
    });
    const held = sides.map(() => 0);
    for (let c = 0; c < count; c += 1) {
      const country = this.countries[grid.country[c]!]!;
      country.size += 1;
      this.owner[c] = country.side;
      held[country.side]! += 1;
    }
    sides
      .flatMap((side) => side.countries)
      .forEach((country, i) => {
        this.countries[i]!.seat = grid.nearestCell(country.seat.at, i);
      });
    this.seen = this.owner.slice();
    this.density = held.map((cells, s) => this.startArmy[s]! / Math.max(1, cells));
    this.homeCells = held;
    this.fortune = sides.map(() => this.gaussian() * FORTUNE * 1.3);
    [this.landmass, this.landmassSize] = this.labelLandmasses();
    this.satelliteOf = this.findSatellites();
  }

  run(): War {
    this.log("start", { side: 0, country: 0 });
    this.save();
    while (this.tick < MAX_TICKS) {
      this.tick += 1;
      this.step();
      this.noteFlips();
      const standing = this.alive.filter(Boolean).length;
      const settled = standing <= 1 && !this.isAnythingFalling();
      if (this.tick % SNAPSHOT_EVERY === 0 || settled) this.save();
      if (settled) break;
    }
    const winner = this.strongest();
    const last = this.snapshots[this.snapshots.length - 1];
    // Nobody may be left behind enemy lines once it is over.
    if (last) this.owner.fill(winner);
    this.tick += SNAPSHOT_EVERY;
    this.noteFlips();
    this.save();
    this.log("victory", { side: winner, country: this.leader(winner) });
    return {
      snapshots: this.snapshots,
      flips: this.flips,
      events: this.events,
      winner,
      seats: this.countries.map((country) => country.seat),
      landmass: this.landmass,
    };
  }

  /* ---------------------------------------------------------------- */

  private log(kind: WarEventKind, about: Partial<Omit<WarEvent, "tick" | "kind">>): void {
    this.events.push({
      tick: this.tick,
      kind,
      side: 0,
      country: -1,
      cell: -1,
      from: -1,
      target: -1,
      ...about,
    });
  }

  private noteFlips(): void {
    const { owner, seen, tick } = this;
    for (let cell = 0; cell < owner.length; cell += 1) {
      if (owner[cell] === seen[cell]) continue;
      this.flips.push({ tick, cell, from: seen[cell]!, to: owner[cell]! });
      seen[cell] = owner[cell]!;
    }
  }

  private save(): void {
    this.snapshots.push({
      tick: this.tick,
      owner: this.owner.slice(),
      army: [...this.army],
      losses: [...this.losses],
      fighting: this.countries.map((c) => c.fighting),
    });
  }

  private leader(side: number): number {
    let best = -1;
    this.countries.forEach((country, i) => {
      if (country.side !== side) return;
      const known = this.countries[best];
      const rank = (c: CountryState) => (c.fighting ? 1e12 : 0) + c.troops;
      if (!known || rank(country) > rank(known)) best = i;
    });
    return best;
  }

  private strongest(): number {
    const held = this.cellsHeld();
    let best = 0;
    this.army.forEach((_, s) => {
      const score = (i: number) => (this.alive[i] ? 1e9 : 0) + held[i]!;
      if (score(s) > score(best)) best = s;
    });
    return best;
  }

  private cellsHeld(): number[] {
    const held = this.army.map(() => 0);
    for (const side of this.owner) held[side]! += 1;
    return held;
  }

  private labelLandmasses(): [Int32Array, number[]] {
    const { count, neighbours } = this.grid;
    const label = new Int32Array(count).fill(-1);
    const sizes: number[] = [];
    const queue = new Int32Array(count);
    for (let start = 0; start < count; start += 1) {
      if (label[start] !== -1) continue;
      let head = 0;
      let tail = 0;
      queue[tail++] = start;
      label[start] = sizes.length;
      while (head < tail) {
        const c = queue[head++]!;
        for (let n = c * 8; n < c * 8 + 8; n += 1) {
          const other = neighbours[n]!;
          if (other === -1 || label[other] !== -1) continue;
          label[other] = sizes.length;
          queue[tail++] = other;
        }
      }
      sizes.push(tail);
    }
    return [label, sizes];
  }

  private gaussian(): number {
    return (this.random() + this.random() + this.random() + this.random() - 2) * 1.73;
  }

  /** For every cell on a minor island, the mainland cell it follows. Otherwise -1. */
  private findSatellites(): Int32Array {
    const { grid, landmass, landmassSize } = this;
    const follows = new Int32Array(grid.count).fill(-1);
    const seats = new Set(this.countries.map((country) => landmass[country.seat]!));
    const members = landmassSize.map((): number[] => []);
    for (let c = 0; c < grid.count; c += 1) members[landmass[c]!]!.push(c);
    members.forEach((cells, mass) => {
      const home = grid.country[cells[0]!]!;
      const isMinor = cells.length < this.countries[home]!.size * SATELLITE_SHARE;
      if (seats.has(mass) || !isMinor) return;
      let host = -1;
      let least = Infinity;
      for (let c = 0; c < grid.count; c += 1) {
        const size = landmassSize[landmass[c]!]!;
        if (grid.country[c] !== home || size <= cells.length * 2) continue;
        const distance = this.distance(c, cells[0]!);
        if (distance >= least) continue;
        least = distance;
        host = c;
      }
      if (host !== -1) for (const c of cells) follows[c] = host;
    });
    // An island that follows an island follows whatever that one follows.
    for (let c = 0; c < grid.count; c += 1) {
      for (let hops = 0; hops < 8 && follows[c] !== -1 && follows[follows[c]!] !== -1; hops += 1) {
        follows[c] = follows[follows[c]!]!;
      }
    }
    return follows;
  }

  private isAnythingFalling(): boolean {
    return this.fallsAt.some((tick) => tick > this.tick);
  }

  /** Fighting value: troops, worn down by lost land at home. */
  private power(): number[] {
    const home = this.army.map(() => 0);
    const held = this.army.map(() => 0);
    const { country, count } = this.grid;
    for (let c = 0; c < count; c += 1) {
      const side = this.countries[country[c]!]!.side;
      home[side]! += 1;
      if (this.owner[c] === side) held[side]! += 1;
    }
    const leading = this.strongest();
    // A war that has gone on for ages finally tips towards whoever holds the most.
    const tired = Math.max(0, this.tick - EXHAUSTION_TICK * 2) / 200;
    return this.army.map((troops, s) => {
      const share = held[s]! / Math.max(1, home[s]!);
      const spirit = Math.exp(this.fortune[s]!) * (s === leading ? 1 + tired : 1);
      return Math.max(1, troops * (0.55 + 0.45 * share) * spirit);
    });
  }

  private step(): void {
    const { tick, grid } = this;
    for (let c = 0; c < grid.count; c += 1) {
      if (this.fallsAt[c] !== tick) continue;
      this.owner[c] = this.fallsTo[c]!;
      this.fallsAt[c] = -1;
      this.progress[c] = 0;
    }
    for (let c = 0; c < grid.count; c += 1) {
      const host = this.satelliteOf[c]!;
      if (host !== -1) this.owner[c] = this.owner[host]!;
    }
    this.fortune.forEach((value, s) => {
      this.fortune[s] = value * 0.985 + this.gaussian() * FORTUNE * 0.17;
    });
    const power = this.power();
    this.fight(power);
    this.planOffensives(power);
    if (tick >= this.nextLanding) this.planLanding(power);
    if (tick % 3 === 0) this.checkCountries();
    if (tick % 4 === 0) this.relievePockets();

    // Drafts replace part of the losses, as long as there is land to draft from.
    const held = this.cellsHeld();
    this.army.forEach((troops, s) => {
      if (!this.alive[s]) return;
      const start = this.startArmy[s]!;
      const land = Math.min(1.8, held[s]! / this.homeCells[s]!);
      this.army[s] = Math.min(Math.max(start * 1.05, troops), troops + start * 0.0016 * land);
    });
  }

  private fight(power: readonly number[]): void {
    const { grid, owner, progress, tick } = this;
    const { neighbours, count, column, row } = grid;
    const sides = this.army.length;
    const contact = new Float64Array(sides);
    const flips: [cell: number, to: number][] = [];
    // The longer it lasts, the more a small edge is worth and the less luck counts.
    const late = Math.max(0, tick - EXHAUSTION_TICK) / 110;
    const luck = 0.85 / (1 + late);

    for (let c = 0; c < count; c += 1) {
      const holder = owner[c]!;
      if (this.fallsAt[c] !== -1) continue;
      let attacker = -1;
      let supplied = 0;
      for (let n = 0; n < 8; n += 1) {
        const other = neighbours[c * 8 + n]!;
        if (other === -1) continue;
        const side = owner[other]!;
        if (side === holder || !this.alive[side]) continue;
        contact[side]! += n < 4 ? 1 : 0.7;
        if (this.cutOff[other] === 0) supplied += 1;
      }
      let weight = 0;
      for (let s = 0; s < sides; s += 1) {
        if (contact[s]! > weight) {
          weight = contact[s]!;
          attacker = s;
        }
        contact[s] = 0;
      }
      // Troops without supplies hold on for as long as they can. They do not attack.
      if (attacker === -1 || supplied === 0) {
        if (progress[c]! > 0) progress[c] = progress[c]! * 0.8;
        continue;
      }
      const x = column[c]!;
      const y = row[c]!;
      const edge =
        Math.log(power[attacker]! / power[holder]!) * 0.72 * (1 + late) +
        this.boostAt(x, y, attacker, holder) +
        (this.cutOff[c] ? 0.9 : 0) +
        // Whoever is lucky here is unlucky on the other side of the line.
        (attacker < holder ? 1 : -1) *
          luck *
          (this.noise.at(x / 12, y / 12, tick / 24) +
            0.6 * this.noise.at(x / 5 + 31, y / 5 + 17, tick / 14));
      if (edge <= 0.04) {
        progress[c] = Math.max(0, progress[c]! - 0.04);
        continue;
      }
      // A cell half surrounded falls sooner, which keeps fronts from fraying.
      const squeeze = clamp((weight / 2.4) ** 0.8, 0.4, 2.2);
      progress[c] = progress[c]! + 0.3 * Math.tanh(edge) * squeeze * this.ground[c]!;
      const cost = this.density[holder]!;
      this.lose(holder, cost * 0.045 * squeeze);
      this.lose(attacker, cost * 0.03);
      if (progress[c]! >= 1) flips.push([c, attacker]);
    }
    for (const [c, to] of flips) {
      const from = owner[c]!;
      owner[c] = to;
      progress[c] = 0;
      const cost = this.density[from]!;
      this.lose(from, cost * 0.62);
      this.lose(to, Math.min(cost, this.density[to]! * 2.5) * 0.4);
    }
  }

  private lose(side: number, troops: number): void {
    // The last few per cent never give out: an army that is beaten surrenders instead.
    const least = this.startArmy[side]! * 0.04;
    const lost = Math.min(troops, Math.max(0, this.army[side]! - least));
    this.army[side]! -= lost;
    this.losses[side]! += lost;
  }

  private boostAt(x: number, y: number, attacker: number, holder: number): number {
    let boost = 0;
    const { column, row } = this.grid;
    for (const push of this.offensives) {
      const sign = push.side === attacker ? 1 : push.side === holder ? -0.6 : 0;
      if (sign === 0) continue;
      const dx = (x - column[push.cell]!) / push.radius;
      const dy = (y - row[push.cell]!) / push.radius;
      // Long and narrow, with most of its weight ahead of the tip.
      const ahead = dx * push.dx + dy * push.dy;
      const aside = dx * push.dy - dy * push.dx;
      const along = ahead > 0 ? ahead / 1.5 : ahead / 1.1;
      boost += sign * push.strength * Math.exp(-(along * along + (aside / 0.62) ** 2));
    }
    return boost;
  }

  /** Cells of a side that touch an enemy still fighting. */
  private frontOf(side: number, against = -1): number[] {
    const { neighbours, count } = this.grid;
    const front: number[] = [];
    for (let c = 0; c < count; c += 1) {
      if (this.owner[c] !== side) continue;
      for (let n = c * 8; n < c * 8 + 4; n += 1) {
        const other = neighbours[n]!;
        if (other === -1) continue;
        const enemy = this.owner[other]!;
        if (enemy === side || !this.alive[enemy] || (against !== -1 && enemy !== against)) continue;
        front.push(c);
        break;
      }
    }
    return front;
  }

  private distance(a: number, b: number): number {
    const { column, row } = this.grid;
    return Math.hypot(column[a]! - column[b]!, row[a]! - row[b]!);
  }

  private planOffensives(power: readonly number[]): void {
    const { tick } = this;
    this.offensives = this.offensives.filter(
      (push) => push.until > tick && this.alive[push.side] && this.alive[push.against],
    );
    // Spearheads follow the front towards their goal.
    if (tick % 4 === 0) {
      for (const push of this.offensives) {
        if (push.target === -1) continue;
        const seat = this.countries[push.target]!.seat;
        const front = this.frontOf(push.side, push.against);
        let least = this.distance(push.cell, seat) + 3;
        for (const c of front) {
          const reach = this.distance(c, seat);
          if (reach < least && this.distance(c, push.cell) < push.radius * 1.2) {
            least = reach;
            push.cell = c;
          }
        }
        this.aim(push);
      }
    }
    this.army.forEach((_, side) => {
      if (!this.alive[side] || tick < this.nextOffensive[side]!) return;
      const strongest = Math.max(...power);
      const eagerness = 0.5 + power[side]! / strongest;
      this.nextOffensive[side] = tick + Math.round((24 + this.random() * 22) / eagerness);
      const front = this.frontOf(side);
      if (front.length === 0) return;
      const target = this.pickTarget(side, front);
      if (target === null) return;
      const radius = clamp(Math.sqrt(this.grid.count) * 0.062, 2.5, 7);
      const push: Offensive = {
        isLanding: false,
        dx: 0,
        dy: 0,
        side,
        against: target.against,
        target: target.country,
        cell: target.cell,
        radius,
        strength: 1.35 + this.random() * 0.9,
        until: tick + 26 + Math.floor(this.random() * 22),
      };
      this.aim(push);
      this.offensives.push(push);
      this.log("push", { side, country: this.leader(side), cell: target.cell, target: target.country });
    });
  }

  /** Points an offensive at the capital it is after. */
  private aim(push: Offensive): void {
    if (push.target === -1) return;
    const { column, row } = this.grid;
    const { seat } = this.countries[push.target]!;
    const dx = column[seat]! - column[push.cell]!;
    const dy = row[seat]! - row[push.cell]!;
    const length = Math.hypot(dx, dy);
    push.dx = length > 0 ? dx / length : 0;
    push.dy = length > 0 ? dy / length : 0;
  }

  /** The enemy capital that is easiest to get at from the front, more or less. */
  private pickTarget(
    side: number,
    front: readonly number[],
  ): { country: number; against: number; cell: number } | null {
    let best: { country: number; against: number; cell: number } | null = null;
    let least = Infinity;
    this.countries.forEach((country, i) => {
      if (country.side === side || !country.fighting || country.seatLost) return;
      if (this.owner[country.seat] === side) return;
      const luck = 0.7 + this.random() * 0.8;
      for (const c of front) {
        const reach = this.distance(c, country.seat) * luck;
        if (reach >= least) continue;
        const against = this.enemyBeside(c, side);
        if (against === -1) continue;
        least = reach;
        best = { country: i, against, cell: c };
      }
    });
    return best;
  }

  private enemyBeside(cell: number, side: number): number {
    for (let n = cell * 8; n < cell * 8 + 8; n += 1) {
      const other = this.grid.neighbours[n]!;
      if (other === -1) continue;
      const owner = this.owner[other]!;
      if (owner !== side && this.alive[owner]) return owner;
    }
    return -1;
  }

  /** Where no front connects two enemies, somebody has to cross the sea. */
  private planLanding(power: readonly number[]): void {
    const { tick, grid, landmass } = this;
    this.nextLanding = tick + 5;
    const sides = this.army.length;
    const holdings = this.landmassSize.map(() => new Int32Array(sides));
    for (let c = 0; c < grid.count; c += 1) {
      if (this.fallsAt[c] === -1) holdings[landmass[c]!]![this.owner[c]!]! += 1;
    }
    const contested = holdings.some(
      (held) => held.filter((cells, s) => cells > 0 && this.alive[s]).length > 1,
    );

    /** Land held by one side alone, out of everybody else's reach on foot. */
    const targets: { mass: number; holder: number; size: number }[] = [];
    const followers = new Set<number>();
    this.satelliteOf.forEach((host, c) => {
      if (host !== -1) followers.add(landmass[c]!);
    });
    holdings.forEach((held, mass) => {
      if (followers.has(mass)) return;
      const present = [...held.keys()].filter((s) => held[s]! > 0 && this.alive[s]);
      const [holder] = present;
      if (present.length === 1 && holder !== undefined) {
        targets.push({ mass, holder, size: held[holder]! });
      }
    });
    if (targets.length === 0) return;

    // The rest of the war is more urgent than an island, unless there is no rest.
    const patience = contested ? 34 : 3;
    const size = (t: { size: number }) => t.size;
    const choices = targets.filter((t) => this.army.some((_, s) => s !== t.holder && this.alive[s]));
    const pool = choices.sort((a, b) => size(b) - size(a)).slice(0, 6);
    let best: { from: number; to: number; side: number; score: number } | null = null;
    const attemptKey = (side: number, cell: number) => `${side}-${landmass[cell]!}`;
    for (const target of pool) {
      for (let side = 0; side < sides; side += 1) {
        if (side === target.holder || !this.alive[side]) continue;
        const crossing = this.shortestCrossing(side, target.holder, target.mass);
        if (!crossing) continue;
        const advantage = power[side]! / power[target.holder]!;
        const tried = this.attempts.get(attemptKey(side, crossing.to)) ?? 0;
        // Nobody opens a second front while losing the first, or keeps failing at one beach.
        if (contested && (advantage < 0.75 || tried > 2)) continue;
        const score =
          (((crossing.distance + 6) * (1 + tried)) / advantage ** 0.8 / Math.sqrt(target.size)) *
          (0.8 + this.random() * 0.4);
        if (!best || score < best.score) best = { ...crossing, side, score };
      }
    }
    if (!best) return;
    this.nextLanding = tick + patience + Math.floor(this.random() * 8);
    const key = attemptKey(best.side, best.to);
    this.attempts.set(key, (this.attempts.get(key) ?? 0) + 1);
    this.land(best.from, best.to, best.side);
  }

  private shortestCrossing(
    side: number,
    holder: number,
    mass: number,
  ): { from: number; to: number; distance: number } | null {
    const { grid, landmass, owner } = this;
    const shores: [number[], number[]] = [[], []];
    for (let c = 0; c < grid.count; c += 1) {
      const isHome = owner[c] === side;
      if (!isHome && (owner[c] !== holder || landmass[c] !== mass)) continue;
      let open = false;
      for (let n = c * 8; n < c * 8 + 4 && !open; n += 1) open = grid.neighbours[n] === -1;
      if (open) shores[isHome ? 0 : 1].push(c);
    }
    // Fleets sail from coast to coast. Only the landlocked have to come by air.
    const seaside = (cells: number[]) => {
      const coastal = cells.filter((c) => grid.coast[c]);
      return coastal.length > 0 ? coastal : cells;
    };
    const thin = (cells: number[], most: number) => {
      const every = Math.max(1, Math.ceil(cells.length / most));
      const start = Math.floor(this.random() * every);
      return cells.filter((_, i) => i % every === start);
    };
    const homes = thin(seaside(shores[0]), 260);
    const beaches = thin(seaside(shores[1]), 200);
    let best: { from: number; to: number; distance: number } | null = null;
    let least = Infinity;
    for (const to of beaches) {
      const luck = 1 + this.random() * 0.3;
      for (const from of homes) {
        const distance = this.distance(from, to);
        if (distance * luck >= least) continue;
        least = distance * luck;
        best = { from, to, distance };
      }
    }
    return best;
  }

  private land(from: number, to: number, side: number): void {
    const { grid, tick } = this;
    const against = this.owner[to]!;
    const size = this.landmassSize[this.landmass[to]!]!;
    const beach = clamp(Math.sqrt(size) * 0.07, 1, 4);
    const queue = [to];
    const reached = new Map([[to, 0]]);
    for (let i = 0; i < queue.length; i += 1) {
      const c = queue[i]!;
      const distance = reached.get(c)!;
      if (this.owner[c] === against) {
        this.owner[c] = side;
        this.progress[c] = 0;
        this.lose(against, this.density[against]! * 0.6);
        this.lose(side, this.density[against]! * 0.5);
      }
      if (distance >= beach) continue;
      for (let n = c * 8; n < c * 8 + 4; n += 1) {
        const other = grid.neighbours[n]!;
        if (other === -1 || reached.has(other)) continue;
        reached.set(other, distance + 1);
        queue.push(other);
      }
    }
    const target = this.countries.findIndex((c) => c.seat !== -1 && this.landmass[c.seat] === this.landmass[to] && c.side === against);
    // Ships and aircraft keep a fresh beachhead alive until it can stand by itself.
    const push: Offensive = {
      isLanding: true,
      dx: 0,
      dy: 0,
      side,
      against,
      target,
      cell: to,
      radius: clamp(Math.sqrt(grid.count) * 0.1, 4, 12),
      strength: 1.7,
      until: tick + 44,
    };
    this.aim(push);
    this.offensives.push(push);
    this.log("landing", { side, country: grid.country[to]!, cell: to, from });
  }

  /** Cut-off troops run out of supplies and give up. */
  private relievePockets(): void {
    const { grid, owner } = this;
    const { neighbours, count } = grid;
    const label = new Int32Array(count).fill(-1);
    const queue = new Int32Array(count);
    const held = this.cellsHeld();
    this.cutOff.fill(0);
    for (let start = 0; start < count; start += 1) {
      if (label[start] !== -1) continue;
      const side = owner[start]!;
      let head = 0;
      let tail = 0;
      let enemy = -1;
      let hasSeat = false;
      let hasPort = false;
      queue[tail++] = start;
      label[start] = start;
      while (head < tail) {
        const c = queue[head++]!;
        if (grid.coast[c]) hasPort = true;
        for (let n = c * 8; n < c * 8 + 4; n += 1) {
          const other = neighbours[n]!;
          if (other === -1) continue;
          if (owner[other] !== side) {
            if (this.alive[owner[other]!]) enemy = owner[other]!;
          } else if (label[other] === -1) {
            label[other] = start;
            queue[tail++] = other;
          }
        }
      }
      for (const country of this.countries) {
        if (country.side === side && country.fighting && label[country.seat] === start) hasSeat = true;
      }
      const isGuarded = this.offensives.some(
        (push) => push.isLanding && push.side === side && label[push.cell] === start,
      );
      if (enemy === -1 || hasSeat || isGuarded || tail > held[side]! * 0.45) continue;
      if (!hasPort) for (let i = 0; i < tail; i += 1) this.cutOff[queue[i]!] = 1;
      if (tail > Math.max(5, held[side]! * 0.12)) continue;
      for (let i = 0; i < tail; i += 1) {
        const c = queue[i]!;
        this.progress[c] = this.progress[c]! + (tail < 6 ? 1 : 0.3);
      }
    }
  }

  private checkCountries(): void {
    const { grid } = this;
    const held = this.countries.map(() => 0);
    for (let c = 0; c < grid.count; c += 1) {
      const i = grid.country[c]!;
      if (this.owner[c] === this.countries[i]!.side) held[i]! += 1;
    }
    this.countries.forEach((country, i) => {
      if (!country.fighting) return;
      const captor = this.owner[country.seat]!;
      const isLost = captor !== country.side;
      // Lost, or won back: `side` says which.
      if (isLost !== country.seatLost) {
        this.log("capital", { side: captor, country: i, cell: country.seat });
      }
      if (isLost && !country.seatLost) country.lostAt = this.tick;
      country.seatLost = isLost;
      const share = held[i]! / Math.max(1, country.size);
      const isShaken = isLost && this.tick - country.lostAt >= SHOCK_TICKS;
      if ((isShaken && share < 0.56) || share < 0.16) this.surrender(i);
    });
  }

  private surrender(index: number): void {
    const country = this.countries[index]!;
    const { side } = country;
    country.fighting = false;
    const partners = this.countries.filter((c) => c.side === side && c.fighting);
    const left = partners.reduce((sum, c) => sum + c.troops, 0);
    const captor = this.owner[country.seat]!;
    this.log("surrender", { side: captor, country: index, cell: country.seat });
    if (partners.length > 0) {
      this.army[side] = this.army[side]! * (left / (left + country.troops));
      this.collapse(side, (c) => this.grid.country[c] === index);
      return;
    }
    this.alive[side] = false;
    if (this.countries.filter((c) => c.side === side).length > 1) {
      this.log("defeat", { side, country: this.leader(side) });
    }
    this.collapse(side, () => true);
  }

  /** Hands a side's cells to the nearest enemy, those closest to the front first. */
  private collapse(side: number, isAffected: (cell: number) => boolean): void {
    const { grid, owner, tick } = this;
    const { neighbours, count } = grid;
    const left: number[] = [];
    const queue: number[] = [];
    const distance = new Float64Array(count).fill(Infinity);
    const heir = new Int16Array(count).fill(-1);
    for (let c = 0; c < count; c += 1) {
      if (this.satelliteOf[c] !== -1) continue;
      if (owner[c] === side && isAffected(c)) left.push(c);
      else if (owner[c] !== side && this.alive[owner[c]!]) {
        heir[c] = owner[c]!;
        distance[c] = 0;
        queue.push(c);
      }
    }
    const affected = new Set(left);
    for (let i = 0; i < queue.length; i += 1) {
      const c = queue[i]!;
      for (let n = c * 8; n < c * 8 + 8; n += 1) {
        const other = neighbours[n]!;
        if (other === -1 || !affected.has(other) || heir[other] !== -1) continue;
        heir[other] = heir[c]!;
        distance[other] = distance[c]! + 1;
        queue.push(other);
      }
    }
    const furthest = left.reduce(
      (most, c) => (heir[c] === -1 ? most : Math.max(most, distance[c]!)),
      1,
    );
    const isAny = this.alive.some(Boolean);
    const fallback = this.strongest();
    for (const c of left) {
      const to = heir[c] !== -1 ? heir[c]! : fallback;
      if (!isAny || to === side) continue;
      const delay = heir[c] !== -1 ? (distance[c]! / furthest) * COLLAPSE_TICKS : COLLAPSE_TICKS / 2;
      this.fallsAt[c] = tick + 1 + Math.round(delay);
      this.fallsTo[c] = to;
    }
  }
}
