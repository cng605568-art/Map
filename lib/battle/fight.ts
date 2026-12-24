import type { Atlas } from "./atlas";
import type { BattleRequest, BattleResult, BattleSideInput } from "./types";

/** What to fight, by country id. The worker looks everything else up itself. */
export interface BattleOrder extends Omit<BattleRequest, "sides"> {
  sides: { id: string; name: string; fill: string; border: string; countryIds: string[] }[];
}

export type BattleReply =
  | { job: number; result: BattleResult }
  | { job: number; error: string };

let atlas: Promise<Atlas> | null = null;

/** Runs in the worker, or on the page where workers are not to be had. */
export async function fight(order: BattleOrder): Promise<BattleResult> {
  const [{ Atlas: AtlasClass }, { runBattle }] = await Promise.all([
    import("./atlas"),
    import("./director"),
  ]);
  atlas ??= AtlasClass.load();
  const world = await atlas.catch((error: unknown) => {
    // The next battle should try the network again.
    atlas = null;
    throw error;
  });
  const roster = world.countries(order.sides.flatMap((side) => side.countryIds));
  const sides = order.sides.map((side): BattleSideInput => {
    const countries = side.countryIds.flatMap((id) => roster.get(id) ?? []);
    if (countries.length === 0) throw new Error(`${side.name} has no country that can fight.`);
    return { ...side, countries: countries.sort((a, b) => b.troops - a.troops) };
  });
  return runBattle({ ...order, sides }, world.isLand);
}
