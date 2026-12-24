"use client";

import { useEffect } from "react";
import { useBattleStore } from "@/store/battleStore";
import "./battle.css";
import { BattleFighting, BattleOver, BattleWatching } from "./BattleReport";
import { BattleSetup } from "./BattleSetup";
import { BattleFilming } from "./BattleVideo";

/** Beside the map on a wide screen, below it on a phone, so that both stay in view. */
export function BattlePanel() {
  const phase = useBattleStore((s) => s.phase);
  const result = useBattleStore((s) => s.result);

  // Coming from the bottom of one step must not start the next one half scrolled.
  useEffect(() => {
    document.querySelector(".battle-body")?.scrollTo({ top: 0 });
  }, [phase]);

  return (
    <aside aria-label="Battle" className="battle-panel [grid-area:inspector]" data-phase={phase}>
      {phase === "setup" && <BattleSetup />}
      {phase === "fighting" && <BattleFighting />}
      {phase === "watching" && result && <BattleWatching result={result} />}
      {phase === "filming" && <BattleFilming />}
      {phase === "result" && result && <BattleOver result={result} />}
    </aside>
  );
}
