"use client";

import type { Map as MapLibreMap } from "maplibre-gl";
import { useMemo } from "react";
import { selectInBattle, useBattleStore } from "@/store/battleStore";
import { useMapStore } from "@/store/mapStore";
import { useWarStore } from "@/store/warStore";
import type { Faction, TroopMarker } from "@/types/war";
import "./markers/markers.css";
import { StampMarkerView } from "./markers/StampMarkerView";
import { TroopMarkerView } from "./markers/TroopMarkerView";
import { useMarkerPlacement } from "./markers/useMarkerPlacement";
import { useFreshness, useMarkerStage } from "./markers/useMarkerStage";

/** Keyframes keep a deleted faction's counters so that Undo can bring them back; they just don't show. */
function withoutDeletedFactions(troops: TroopMarker[], factions: Faction[]): TroopMarker[] {
  const isShown = ({ factionId }: TroopMarker) =>
    factionId === null || factions.some((f) => f.id === factionId);
  return troops.every(isShown) ? troops : troops.filter(isShown);
}

/** Troop counters and battle stamps, one MapLibre Marker each. */
export function MarkerLayer() {
  const map = useMapStore((s) => s.map);
  return map && <Markers map={map} />;
}

function Markers({ map }: { map: MapLibreMap }) {
  const allTroops = useWarStore((s) => s.scene.troops);
  const factions = useWarStore((s) => s.factions);
  const troops = useMemo(() => withoutDeletedFactions(allTroops, factions), [allTroops, factions]);
  const stamps = useWarStore((s) => s.scene.stamps);
  const selection = useWarStore((s) => s.selection);
  const inBattle = useBattleStore(selectInBattle);
  const isIdle = useWarStore((s) => !s.cinema && s.playback.status !== "playing");
  const interactive = isIdle && !inBattle;
  const isPainting = useWarStore((s) => s.isPainting);

  // A stroke in progress sweeps over markers as if they were not there.
  useMarkerStage(map, !interactive || isPainting);
  useMarkerPlacement(map, interactive);
  const isFreshStamp = useFreshness(stamps);
  const isFreshTroop = useFreshness(troops);

  return (
    <>
      {stamps.map((stamp) => (
        <StampMarkerView
          key={stamp.id}
          map={map}
          stamp={stamp}
          selected={selection?.type === "stamp" && selection.id === stamp.id}
          interactive={interactive}
          isFresh={isFreshStamp}
        />
      ))}
      {troops.map((troop) => (
        <TroopMarkerView
          key={troop.id}
          map={map}
          troop={troop}
          selected={selection?.type === "troop" && selection.id === troop.id}
          interactive={interactive}
          isFresh={isFreshTroop}
        />
      ))}
    </>
  );
}
