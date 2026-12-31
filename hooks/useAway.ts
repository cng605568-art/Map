import { selectInBattle, useBattleStore } from "@/store/battleStore";
import { selectInFight, useFightStore } from "@/store/fightStore";

/**
 * True in Battle and in Fight: the editor is set aside, so nothing edits the war or
 * touches the project until it is back.
 */
export function useIsAway(): boolean {
  const inBattle = useBattleStore(selectInBattle);
  const inFight = useFightStore(selectInFight);
  return inBattle || inFight;
}

export function isAway(): boolean {
  return selectInBattle(useBattleStore.getState()) || selectInFight(useFightStore.getState());
}
