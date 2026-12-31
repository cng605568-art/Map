"use client";

import { LucideProvider } from "lucide-react";
import { useEffect } from "react";
import { BattlePanel } from "@/components/battle/BattlePanel";
import { FilmScreen } from "@/components/battle/FilmScreen";
import { FightArena } from "@/components/fight/FightArena";
import { FightPanel } from "@/components/fight/FightPanel";
import { AppSkeleton } from "@/components/editor/AppSkeleton";
import { CinemaControls } from "@/components/editor/CinemaControls";
import { QuickBar } from "@/components/editor/QuickBar";
import { TopBar } from "@/components/editor/TopBar";
import { ToolRail } from "@/components/editor/ToolRail";
import { Inspector } from "@/components/editor/Inspector";
import { FightScreen } from "@/components/fights/FightScreen";
import { Atmosphere } from "@/components/hud/Atmosphere";
import { CasualtiesPanel } from "@/components/hud/CasualtiesPanel";
import { DateHud } from "@/components/hud/DateHud";
import { HeadlineHud } from "@/components/hud/HeadlineHud";
import { MarkerLayer } from "@/components/map/MarkerLayer";
import { UnitLayer } from "@/components/map/units/UnitLayer";
import { WarMap } from "@/components/map/WarMap";
import { TimelineDock } from "@/components/timeline/TimelineDock";
import { Toaster } from "@/components/ui/Toaster";
import { Tooltips } from "@/components/ui/Tooltips";
import { useAppLifecycle } from "@/hooks/useAppLifecycle";
import { useKeyboardShortcuts } from "@/hooks/useKeyboardShortcuts";
import { useWakeLock } from "@/hooks/useWakeLock";
import { playback } from "@/lib/playbackEngine";
import { selectInBattle, useBattleStore } from "@/store/battleStore";
import { selectInFight, useFightStore } from "@/store/fightStore";
import { useWarStore } from "@/store/warStore";
import "@/components/editor/mobile.css";

export default function WarMapApp() {
  const cinema = useWarStore((s) => s.cinema);
  const inBattle = useBattleStore(selectInBattle);
  const isFilming = useBattleStore((s) => s.phase === "filming");
  const inFight = useFightStore(selectInFight);
  // The editor is set aside in both modes.
  const isAway = inBattle || inFight;
  const opened = useAppLifecycle();
  useKeyboardShortcuts();
  useWakeLock();

  // Playback goes on without its controls, so cinema mode can hide them.
  useEffect(() => playback.watch(), []);

  return (
    // One line weight for every icon, whatever its size.
    <LucideProvider strokeWidth={1.5} absoluteStrokeWidth>
      <div
        className="app-frame"
        data-cinema={cinema || undefined}
        data-battle={isAway || undefined}
        inert={!opened}
      >
        {!cinema && <TopBar />}
        {!cinema && !isAway && <ToolRail />}
        <main className="stage" aria-label="War map">
          <WarMap />
          {/* A fight covers the map. A video has all of this in its own picture. */}
          {inFight ? (
            <FightArena />
          ) : isFilming ? (
            <FilmScreen />
          ) : (
            <>
              <UnitLayer />
              <MarkerLayer />
              <Atmosphere />
              <CasualtiesPanel />
              <DateHud />
              <HeadlineHud />
              {inBattle && <FightScreen />}
            </>
          )}
        </main>
        {!cinema && !isAway && (
          <>
            <QuickBar />
            <Inspector />
            <TimelineDock />
          </>
        )}
        {!cinema && inBattle && <BattlePanel />}
        {!cinema && inFight && <FightPanel />}
        <CinemaControls />
        <Toaster />
      </div>
      {!opened && <AppSkeleton overlay />}
      {!cinema && <Tooltips />}
    </LucideProvider>
  );
}
