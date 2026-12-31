"use client";

import { countryName, flagFor } from "@/components/battle/battleActions";
import { FilmScreen } from "@/components/battle/FilmScreen";
import { FightScreen } from "@/components/fights/FightScreen";
import { FlagImage } from "@/components/ui/FlagImage";
import { ROUND_NAMES, type Corner } from "@/lib/fights/bout";
import { useFightStore } from "@/store/fightStore";
import { useMapStore } from "@/store/mapStore";
import "./fight.css";
import { skipRound } from "./fightActions";

function Fighter({ corner }: { corner: Corner }) {
  const id = useFightStore((s) => s.countries[corner]);
  const fighter = useFightStore((s) => s.bout?.fighters[corner]);
  // Names and flags come from the country file.
  useMapStore((s) => s.countries);
  const shown = fighter ?? (id ? { name: countryName(id), flag: flagFor(id) } : null);
  return (
    <figure className="arena__fighter">
      {shown ? (
        <FlagImage flag={shown.flag} width={320} className="arena__flag" />
      ) : (
        <span aria-hidden className="arena__flag arena__flag--empty">
          ?
        </span>
      )}
      <figcaption>{shown?.name ?? ""}</figcaption>
    </figure>
  );
}

/** What stands behind a fight and between its rounds: who is up against whom, and who won. */
function Card() {
  const phase = useFightStore((s) => s.phase);
  const bout = useFightStore((s) => s.bout);
  const round = useFightStore((s) => s.round);
  const isReady = useFightStore((s) => s.countries.every(Boolean));

  if (phase === "result" && bout) {
    const champion = bout.fighters[bout.winner];
    return (
      <div className="arena__card">
        <p className="arena__heading">Winner</p>
        <figure className="arena__fighter arena__fighter--winner">
          <FlagImage flag={champion.flag} width={320} className="arena__flag" />
          <figcaption>{champion.name}</figcaption>
        </figure>
      </div>
    );
  }
  const scene = bout?.cues[round]?.scene;
  return (
    <div className="arena__card">
      <p className="arena__heading">
        {phase === "playing" && scene
          ? `Round ${round + 1}: ${ROUND_NAMES[scene]}`
          : isReady
            ? "Ready to fight"
            : "Pick two countries"}
      </p>
      <div className="arena__versus">
        <Fighter corner={0} />
        <span aria-hidden>VS</span>
        <Fighter corner={1} />
      </div>
    </div>
  );
}

/** Takes the place of the map. */
export function FightArena() {
  const isFilming = useFightStore((s) => s.phase === "filming");
  if (isFilming) return <FilmScreen />;
  return (
    <>
      <div className="arena">
        <Card />
      </div>
      <FightScreen onSkip={skipRound} />
    </>
  );
}
