"use client";

import { SkipForward, Volume2, VolumeX } from "lucide-react";
import { useEffect, useRef } from "react";
import { useStore } from "zustand";
import { fightStage } from "@/lib/fights/stage";
import { playback } from "@/lib/playbackEngine";
import { setFightSound, useBattleStore } from "@/store/battleStore";
import { useWarStore } from "@/store/warStore";
import "./fights.css";

/** A fight up close, over the map and everything on it. */
export function FightScreen({ onSkip = playback.skipInterlude }: { onSkip?: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const cue = useStore(fightStage, (s) => s.cue);
  const cinema = useWarStore((s) => s.cinema);
  const hasSound = useBattleStore((s) => s.fightSound);

  useEffect(() => {
    fightStage.setState({ host: ref.current });
    return () => fightStage.setState({ host: null });
  }, []);

  return (
    <>
      <div
        ref={ref}
        className="fight-screen"
        data-on={cue !== null || undefined}
        role="img"
        aria-label={cue ? `Soldiers of ${cue.winner.flag.label} fight those of ${cue.loser.flag.label}` : ""}
        aria-hidden={cue === null}
      />
      {cue && !cinema && (
        <div className="fight-controls">
          <button
            type="button"
            className="fight-sound"
            aria-label={hasSound ? "Turn sound off" : "Turn sound on"}
            title={hasSound ? "Turn sound off" : "Turn sound on"}
            onClick={() => setFightSound(!hasSound)}
          >
            {hasSound ? <Volume2 size={16} aria-hidden /> : <VolumeX size={16} aria-hidden />}
          </button>
          <button type="button" onClick={onSkip}>
            Skip
            <SkipForward size={14} aria-hidden />
          </button>
        </div>
      )}
    </>
  );
}
