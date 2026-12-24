"use client";

import { Eraser, Paintbrush } from "lucide-react";
import type { ReactNode } from "react";
import { BATTLE_ICONS } from "@/components/map/BattleIcons";
import { radioKeys } from "@/components/ui/radioKeys";
import { Segmented } from "@/components/ui/Segmented";
import { Slider } from "@/components/ui/Slider";
import { Switch } from "@/components/ui/Switch";
import { BRUSH_MAX_KM, BRUSH_MIN_KM } from "@/lib/constants";
import { cx } from "@/lib/utils";
import { selectActiveFaction, useWarStore } from "@/store/warStore";
import type { BrushSettings, StampKind, ToolId } from "@/types/war";
import { CountrySearch } from "./CountrySearch";
import { CountField } from "./fields";
import { Hint, Key, Section } from "./layout";

const MODES: readonly { value: BrushSettings["mode"]; label: ReactNode }[] = [
  {
    value: "paint",
    label: (
      <>
        <Paintbrush size={14} aria-hidden /> Paint
      </>
    ),
  },
  {
    value: "erase",
    label: (
      <>
        <Eraser size={14} aria-hidden /> Erase
      </>
    ),
  },
];

function BrushOptions() {
  const brush = useWarStore((s) => s.brush);
  const setBrush = useWarStore((s) => s.setBrush);
  return (
    <div className="grid gap-4">
      <Segmented
        label="Brush mode"
        value={brush.mode}
        options={MODES}
        onChange={(mode) => setBrush({ mode })}
        className="w-full"
      />
      <div className="grid gap-1">
        <Slider
          label="Radius"
          value={brush.radiusKm}
          min={BRUSH_MIN_KM}
          max={BRUSH_MAX_KM}
          step={5}
          display={`${brush.radiusKm} km`}
          onChange={(radiusKm) => setBrush({ radiusKm })}
        />
        <Hint className="mouse-only flex items-center gap-1">
          <Key>[</Key>
          <Key>]</Key>
          <span className="mr-2 ml-0.5">resize</span>
          <Key>E</Key>
          <span className="ml-0.5">paint or erase</span>
        </Hint>
      </div>
      <Switch
        label="Land only"
        hint="Fronts stop at the coastline."
        checked={brush.landOnly}
        onChange={(landOnly) => setBrush({ landOnly })}
      />
    </div>
  );
}

function CountryOptions() {
  const name = useWarStore((s) => selectActiveFaction(s)?.name ?? "");
  return (
    <div className="grid gap-4">
      <Hint className="mouse-only">
        Click a country to annex it to {name}. Click it again to release it.
      </Hint>
      <Hint className="touch-only">
        Tap a country to annex it to {name}. Tap it again to release it.
      </Hint>
      <CountrySearch />
    </div>
  );
}

function TroopOptions() {
  const troopTool = useWarStore((s) => s.troopTool);
  const setTroopTool = useWarStore((s) => s.setTroopTool);
  return (
    <div className="grid gap-3">
      <Hint>Pick a spot on a front to place counters.</Hint>
      <div className="grid grid-cols-2 items-start gap-2">
        <CountField
          label="Troops"
          hideLabel={false}
          value={troopTool.value}
          onCommit={(value) => setTroopTool({ value })}
        />
        <CountField
          label="Opposing"
          hideLabel={false}
          value={troopTool.opposingValue}
          disabled={!troopTool.paired}
          onCommit={(opposingValue) => setTroopTool({ opposingValue })}
        />
      </div>
      <div className="grid gap-2">
        <Switch
          label="Place in pairs"
          hint="One counter on each side of the front."
          checked={troopTool.paired}
          onChange={(paired) => setTroopTool({ paired })}
        />
        <Switch
          label="Align to front"
          checked={troopTool.autoAlign}
          onChange={(autoAlign) => setTroopTool({ autoAlign })}
        />
      </div>
    </div>
  );
}

const STAMP_KINDS = Object.keys(BATTLE_ICONS) as StampKind[];

function StampOptions() {
  const stampKind = useWarStore((s) => s.stampKind);
  const setStampKind = useWarStore((s) => s.setStampKind);
  return (
    <div className="grid gap-3">
      <div
        role="radiogroup"
        aria-label="Stamp"
        onKeyDown={radioKeys}
        className="grid grid-cols-4 gap-1"
      >
        {STAMP_KINDS.map((kind) => {
          const { label, Icon } = BATTLE_ICONS[kind];
          const checked = kind === stampKind;
          return (
            <button
              key={kind}
              type="button"
              role="radio"
              aria-checked={checked}
              tabIndex={checked ? 0 : -1}
              onClick={() => setStampKind(kind)}
              className={cx(
                "grid h-16 place-items-center content-center gap-1 rounded-control text-[11px] transition-colors",
                checked
                  ? "bg-chrome-700 text-white outline-1 -outline-offset-1 outline-white/70"
                  : "text-chrome-300 hover:bg-white/8 hover:text-white",
              )}
            >
              <Icon size={30} />
              {label}
            </button>
          );
        })}
      </div>
      <Hint>Place stamps on the map, then select one to turn or resize it.</Hint>
    </div>
  );
}

function Gesture({ action, children }: { action: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 text-[13px]">
      <dt className="text-chrome-300">{action}</dt>
      <dd className="flex items-center gap-1 text-xs text-chrome-400">{children}</dd>
    </div>
  );
}

function PanOptions() {
  return (
    <>
      <dl className="mouse-only grid gap-2">
        <Gesture action="Move">Drag</Gesture>
        <Gesture action="Zoom">Scroll</Gesture>
        <Gesture action="Rotate and tilt">Right-drag</Gesture>
        <Gesture action="Move while painting">
          <Key>Space</Key> + drag
        </Gesture>
      </dl>
      <dl className="touch-only grid gap-2">
        <Gesture action="Move">Drag</Gesture>
        <Gesture action="Zoom">Pinch</Gesture>
        <Gesture action="Rotate">Twist two fingers</Gesture>
        <Gesture action="Tilt">Drag two fingers up or down</Gesture>
      </dl>
    </>
  );
}

const PANELS: Record<ToolId, { title: string; Options: () => ReactNode }> = {
  pan: { title: "Navigate", Options: PanOptions },
  country: { title: "Assign countries", Options: CountryOptions },
  brush: { title: "Brush", Options: BrushOptions },
  troops: { title: "Troop counters", Options: TroopOptions },
  stamp: { title: "Battle stamps", Options: StampOptions },
};

export function ToolOptions() {
  const tool = useWarStore((s) => s.tool);
  const { title, Options } = PANELS[tool];
  return (
    <Section title={title} className="tool-options">
      <Options />
    </Section>
  );
}
