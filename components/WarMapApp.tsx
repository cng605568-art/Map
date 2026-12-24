"use client";

import { LucideProvider } from "lucide-react";
import { AppSkeleton } from "@/components/editor/AppSkeleton";
import { CinemaControls } from "@/components/editor/CinemaControls";
import { TopBar } from "@/components/editor/TopBar";
import { ToolRail } from "@/components/editor/ToolRail";
import { Inspector } from "@/components/editor/Inspector";
import { Atmosphere } from "@/components/hud/Atmosphere";
import { CasualtiesPanel } from "@/components/hud/CasualtiesPanel";
import { DateHud } from "@/components/hud/DateHud";
import { MarkerLayer } from "@/components/map/MarkerLayer";
import { WarMap } from "@/components/map/WarMap";
import { TimelineDock } from "@/components/timeline/TimelineDock";
import { Toaster } from "@/components/ui/Toaster";
import { Tooltips } from "@/components/ui/Tooltips";
import { useAppLifecycle } from "@/hooks/useAppLifecycle";
import { useKeyboardShortcuts } from "@/hooks/useKeyboardShortcuts";
import { useWarStore } from "@/store/warStore";

export default function WarMapApp() {
  const cinema = useWarStore((s) => s.cinema);
  const opened = useAppLifecycle();
  useKeyboardShortcuts();

  return (
    // One line weight for every icon, whatever its size.
    <LucideProvider strokeWidth={1.5} absoluteStrokeWidth>
      <div className="app-frame" data-cinema={cinema || undefined} inert={!opened}>
        {!cinema && <TopBar />}
        {!cinema && <ToolRail />}
        <main className="stage" aria-label="War map">
          <WarMap />
          <MarkerLayer />
          <Atmosphere />
          <CasualtiesPanel />
          <DateHud />
        </main>
        {!cinema && <Inspector />}
        {!cinema && <TimelineDock />}
        <CinemaControls />
        <Toaster />
      </div>
      {!opened && <AppSkeleton overlay />}
      {!cinema && <Tooltips />}
    </LucideProvider>
  );
}
