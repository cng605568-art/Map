import { useWarStore } from "@/store/warStore";
import type { Faction, FactionId } from "@/types/war";

export interface FactionNode {
  faction: Faction;
  /** 0 for a lead faction, 1 for its vassals, and so on. */
  depth: number;
}

/** A missing overlord counts as none, so nothing can drop out of the list. */
function parentOf(factions: readonly Faction[], faction: Faction): FactionId | null {
  return factions.some((f) => f.id === faction.overlordId) ? faction.overlordId : null;
}

/** Depth-first: every vassal directly under its overlord. */
export function factionTree(factions: readonly Faction[]): FactionNode[] {
  const nodes: FactionNode[] = [];
  const visit = (parentId: FactionId | null, depth: number) => {
    for (const faction of factions) {
      if (parentOf(factions, faction) !== parentId) continue;
      nodes.push({ faction, depth });
      visit(faction.id, depth + 1);
    }
  };
  visit(null, 0);
  return nodes;
}

/** The neighbour a faction would trade places with in the tree. */
export function siblingOf(
  factions: readonly Faction[],
  id: FactionId,
  direction: -1 | 1,
): Faction | undefined {
  const faction = factions.find((f) => f.id === id);
  if (!faction) return undefined;
  const parentId = parentOf(factions, faction);
  const siblings = factions.filter((f) => parentOf(factions, f) === parentId);
  return siblings[siblings.indexOf(faction) + direction];
}

/**
 * The store's moveFaction steps through the flat list, where the next entry may
 * be somebody else's vassal and the move would look like nothing happened.
 * Trading places with the visible neighbour is one step, and one undo.
 */
export function swapFactions(a: FactionId, b: FactionId): void {
  const { factions, checkpoint } = useWarStore.getState();
  const first = factions.find((f) => f.id === a);
  const second = factions.find((f) => f.id === b);
  if (!first || !second) return;
  checkpoint();
  useWarStore.setState({
    factions: factions.map((f) => (f === first ? second : f === second ? first : f)),
  });
}
