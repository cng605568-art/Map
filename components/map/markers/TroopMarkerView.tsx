import type { Map as MapLibreMap } from "maplibre-gl";
import { memo } from "react";
import { MARKER_ROTATION_LIMIT } from "@/lib/constants";
import { formatCount } from "@/lib/utils";
import type { TroopMarker } from "@/types/war";
import { TroopEditor } from "./MarkerEditors";
import { MarkerFrame } from "./MarkerFrame";

interface TroopMarkerViewProps {
  map: MapLibreMap;
  troop: TroopMarker;
  selected: boolean;
  interactive: boolean;
  isFresh(id: string): boolean;
}

/**
 * The outline is an SVG stroke behind the fill: round joins keep the corners of
 * a 4 or a 7 clean at any angle, where an HTML text stroke would spike.
 * The hidden HTML twin gives the SVG its size and casts the soft shadow.
 */
function CounterText({ text }: { text: string }) {
  return (
    <span className="counter" aria-hidden>
      <span className="counter-shadow">{text}</span>
      <svg className="counter-face" focusable="false">
        <text x="50%" y=".842em" textAnchor="middle">
          {text}
        </text>
      </svg>
    </span>
  );
}

function sameTroop(a: TroopMarker, b: TroopMarker): boolean {
  return (
    a === b ||
    (a.id === b.id &&
      a.position[0] === b.position[0] &&
      a.position[1] === b.position[1] &&
      a.value === b.value &&
      a.rotation === b.rotation &&
      a.scale === b.scale &&
      a.opacity === b.opacity &&
      a.factionId === b.factionId)
  );
}

export const TroopMarkerView = memo(
  function TroopMarkerView({ map, troop, selected, interactive, isFresh }: TroopMarkerViewProps) {
    const text = formatCount(troop.value);
    return (
      <MarkerFrame
        map={map}
        type="troop"
        id={troop.id}
        position={troop.position}
        rotation={troop.rotation}
        rotationLimit={MARKER_ROTATION_LIMIT}
        scale={troop.scale}
        opacity={troop.opacity}
        label={`Troop counter, ${text}`}
        popoverLabel="Troop counter"
        selected={selected}
        interactive={interactive}
        isFresh={isFresh}
        renderEditor={() => <TroopEditor map={map} troop={troop} />}
      >
        <CounterText text={text} />
      </MarkerFrame>
    );
  },
  // Playback hands over new objects every frame, most of them unchanged.
  (a, b) =>
    a.map === b.map &&
    a.selected === b.selected &&
    a.interactive === b.interactive &&
    a.isFresh === b.isFresh &&
    sameTroop(a.troop, b.troop),
);
