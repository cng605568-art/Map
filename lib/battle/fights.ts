import type { FightSceneId } from "@/lib/fights/scenes";
import type { Flag } from "@/types/war";
import type { Grid } from "./grid";
import { createRandom } from "./random";
import type { FightCue } from "./types";
import type { War } from "./war";

/* Picks the moments of a war that are shown up close, and who wins them. */

/** Fewest keyframes from one fight to the next, so that the map gets its turn. */
const MIN_GAP = 1.6;
/** Shown this much before a capital falls or a country gives up, so that the news confirms it. */
const AHEAD_OF_NEWS = 0.3;
/** Nothing is shown up close before this, or in a very short war before this share of it. */
const OPENING = 1.3;
const OPENING_SHARE = 0.11;
/** Half the width of the piece of front that is looked at, in cells. */
const NEARBY = 9;

const BONUS = { capital: 3, surrender: 1.5, landing: 1.2, push: 0.4 } as const;

export interface FightPlan {
  grid: Grid;
  war: War;
  /** Tick of the war at each keyframe. */
  ticks: readonly number[];
  /** How long the war takes to watch. */
  seconds: number;
  seed: number;
  sideOfCountry: readonly number[];
  countryFlags: readonly Flag[];
}

/** The tick at which each country gave up. What is left of it is then handed over, not fought for. */
type Surrenders = readonly number[];

interface Clash {
  position: number;
  cell: number;
  winner: number;
  /** Country that is losing there. */
  loser: number;
  score: number;
}

/** The biggest comes last: tanks, and then the bombers. */
function programme(seconds: number, segments: number, random: () => number): FightSceneId[] {
  const foot: FightSceneId[] = random() < 0.5 ? ["assault", "defence"] : ["defence", "assault"];
  const [first = "assault", second = "defence"] = foot;
  const all: FightSceneId[] =
    seconds <= 30
      ? [first, "bombing"]
      : seconds <= 60
        ? [first, "duel", "bombing"]
        : [first, "duel", second, "finale"];
  const room = Math.max(1, Math.floor(segments / 3));
  return all.slice(-room);
}

/** What happened on the ground between two keyframes, as the fight that decided it. */
function clashIn(
  plan: FightPlan,
  k: number,
  average: number,
  surrenders: Surrenders,
): Clash | null {
  const { grid, war, ticks, sideOfCountry } = plan;
  const [from, to] = [ticks[k]!, ticks[k + 1]!];
  /** Whose land it is, or else the first on that side who has not given up. */
  const defender = (cell: number, side: number, tick: number): number => {
    const home = grid.country[cell]!;
    if (sideOfCountry[home] === side) return surrenders[home]! >= tick ? home : -1;
    return sideOfCountry.findIndex((other, c) => other === side && surrenders[c]! >= tick);
  };
  const flips = war.flips.filter(
    (flip) =>
      flip.tick > from && flip.tick <= to && defender(flip.cell, flip.from, flip.tick) !== -1,
  );
  if (flips.length === 0) return null;
  const pairs = new Map<string, typeof flips>();
  for (const flip of flips) {
    const key = `${flip.to}>${flip.from}`;
    const pair = pairs.get(key);
    if (pair) pair.push(flip);
    else pairs.set(key, [flip]);
  }
  const [main = []] = [...pairs.values()].sort((a, b) => b.length - a.length);
  const news = war.events
    .filter((e) => e.tick > from && e.tick <= to && e.kind in BONUS)
    .map((event) => ({ event, bonus: BONUS[event.kind as keyof typeof BONUS] }));
  const score = Math.min(3, flips.length / average) + news.reduce((sum, n) => sum + n.bonus, 0);

  const justBefore = (tick: number) => k + (tick - from) / Math.max(1, to - from) - AHEAD_OF_NEWS;
  const fall = news.find(({ event }) => event.kind === "capital" && event.cell !== -1)?.event;
  if (fall && sideOfCountry[fall.country] !== fall.side) {
    const position = justBefore(fall.tick);
    return { position, cell: fall.cell, winner: fall.side, loser: fall.country, score };
  }
  const { from: beaten = 0, to: winner = 0 } = main[0] ?? {};
  const middle = [0, 0];
  for (const { cell } of main) {
    middle[0]! += grid.centreX(cell) / main.length;
    middle[1]! += grid.centreY(cell) / main.length;
  }
  const distance = (cell: number) =>
    Math.hypot(grid.centreX(cell) - middle[0]!, grid.centreY(cell) - middle[1]!);
  const { cell, tick } = main.reduce(
    (best, flip) => (distance(flip.cell) < distance(best.cell) ? flip : best),
    main[0]!,
  );
  const loser = defender(cell, beaten, tick);
  const position = Math.min(k + 0.35, justBefore(surrenders[loser]!));
  return { position, cell, winner, loser, score };
}

/** The winner comes from where its land is. */
function comesFromEast(plan: FightPlan, clash: Clash, k: number, random: () => number): boolean {
  const { grid, war, ticks, sideOfCountry } = plan;
  const snapshot = war.snapshots.findLast(({ tick }) => tick <= ticks[k]!) ?? war.snapshots[0]!;
  const loser = sideOfCountry[clash.loser]!;
  const [x, y] = [grid.column[clash.cell]!, grid.row[clash.cell]!];
  let [winners, losers, winnerX, loserX] = [0, 0, 0, 0];
  for (let c = 0; c < grid.count; c += 1) {
    const [dx, dy] = [grid.column[c]! - x, grid.row[c]! - y];
    if (Math.abs(dx) > NEARBY || Math.abs(dy) > NEARBY) continue;
    if (snapshot.owner[c] === clash.winner) {
      winners += 1;
      winnerX += dx;
    } else if (snapshot.owner[c] === loser) {
      losers += 1;
      loserX += dx;
    }
  }
  if (winners === 0 || losers === 0) return random() < 0.5;
  const lead = winnerX / winners - loserX / losers;
  return Math.abs(lead) < 0.8 ? random() < 0.5 : lead > 0;
}

export function planFights(plan: FightPlan): FightCue[] {
  const { grid, war, ticks, sideOfCountry, countryFlags } = plan;
  const random = createRandom(plan.seed ^ 0x5f1d);
  const segments = ticks.length - 1;
  const average = Math.max(1, war.flips.length / Math.max(1, segments));
  const opening = Math.min(OPENING, segments * OPENING_SHARE);
  const surrenders = sideOfCountry.map(
    (_, c) =>
      war.events.find(({ kind, country }) => kind === "surrender" && country === c)?.tick ??
      Infinity,
  );
  const clashes = Array.from({ length: segments }, (_, k) =>
    clashIn(plan, k, average, surrenders),
  ).flatMap((clash) => {
    // Shown any later than it happened, it would not match the map.
    if (!clash || clash.position < opening) return [];
    return [{ ...clash, position: Math.min(clash.position, segments - 0.35) }];
  });
  // Whoever wins the war also has the last fight.
  const last = clashes.filter(({ winner }) => winner === war.winner);
  const decisive = last
    .filter(({ position }) => position > segments * 0.55)
    .reduce<Clash | null>((best, c) => (!best || c.score >= best.score ? c : best), null);
  const finale = decisive ?? last.at(-1);
  if (!finale) return [];

  const scenes = programme(plan.seconds, segments, random);
  const chosen: Clash[] = [];
  const span = finale.position - MIN_GAP - opening;
  scenes.slice(0, -1).forEach((_, i, before) => {
    const [from, to] = [i, i + 1].map((n) => opening + (span * n) / before.length) as [
      number,
      number,
    ];
    const best = clashes
      .filter(({ position }) => position >= from && position <= to)
      .filter(({ position }) => position - (chosen.at(-1)?.position ?? -MIN_GAP) >= MIN_GAP)
      .reduce<Clash | null>((a, b) => (!a || b.score > a.score ? b : a), null);
    if (best) chosen.push(best);
  });
  const cues = [...chosen, finale];

  return cues.map((clash, i): FightCue => {
    const k = Math.floor(clash.position);
    const { fighting } = war.snapshots.findLast(({ tick }) => tick <= ticks[k]!)!;
    const leads = (c: number) => sideOfCountry[c] === clash.winner;
    const leader = sideOfCountry.findIndex((_, c) => leads(c) && fighting[c]);
    const winner = leader === -1 ? sideOfCountry.indexOf(clash.winner) : leader;
    return {
      position: clash.position,
      scene: scenes[scenes.length - cues.length + i]!,
      isMirrored: comesFromEast(plan, clash, k, random),
      at: grid.toMapPoint(grid.centreX(clash.cell), grid.centreY(clash.cell)),
      winner: { side: clash.winner, flag: countryFlags[winner]! },
      loser: { side: sideOfCountry[clash.loser]!, flag: countryFlags[clash.loser]! },
    };
  });
}
