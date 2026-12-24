import type { Map as MapLibreMap } from "maplibre-gl";
import { memo } from "react";
import { BATTLE_ICONS } from "@/components/map/BattleIcons";
import type { BattleStamp } from "@/types/war";
import { SIDE_ON, StampEditor } from "./MarkerEditors";
import { MarkerFrame } from "./MarkerFrame";

interface StampMarkerViewProps {
  map: MapLibreMap;
  stamp: BattleStamp;
  selected: boolean;
  interactive: boolean;
  isFresh(id: string): boolean;
}

function sameStamp(a: BattleStamp, b: BattleStamp): boolean {
  return (
    a === b ||
    (a.id === b.id &&
      a.kind === b.kind &&
      a.position[0] === b.position[0] &&
      a.position[1] === b.position[1] &&
      a.rotation === b.rotation &&
      a.scale === b.scale &&
      a.opacity === b.opacity)
  );
}

export const StampMarkerView = memo(
  function StampMarkerView({ map, stamp, selected, interactive, isFresh }: StampMarkerViewProps) {
    const { label, Icon } = BATTLE_ICONS[stamp.kind];
    // A tank heading west should drive west, not hang from the ceiling.
    const mirrored = SIDE_ON.has(stamp.kind) && Math.abs(stamp.rotation) > 90;
    return (
      <MarkerFrame
        map={map}
        type="stamp"
        id={stamp.id}
        position={stamp.position}
        rotation={stamp.rotation}
        rotationLimit={180}
        scale={stamp.scale}
        opacity={stamp.opacity}
        label={`Battle stamp, ${label.toLowerCase()}`}
        popoverLabel="Battle stamp"
        selected={selected}
        interactive={interactive}
        isFresh={isFresh}
        renderEditor={() => <StampEditor map={map} stamp={stamp} />}
      >
        {stamp.kind === "explosion" && <span className="stamp-blast" aria-hidden />}
        <span className="stamp-art" data-mirrored={mirrored || undefined}>
          <Icon className="stamp-icon" />
        </span>
      </MarkerFrame>
    );
  },
  (a, b) =>
    a.map === b.map &&
    a.selected === b.selected &&
    a.interactive === b.interactive &&
    a.isFresh === b.isFresh &&
    sameStamp(a.stamp, b.stamp),
);
