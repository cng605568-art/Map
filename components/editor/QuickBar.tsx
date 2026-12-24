"use client";

import { Eraser, Paintbrush, Search, SlidersHorizontal } from "lucide-react";
import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { BATTLE_ICONS } from "@/components/map/BattleIcons";
import { FlagImage } from "@/components/ui/FlagImage";
import { IconButton } from "@/components/ui/IconButton";
import { radioKeys } from "@/components/ui/radioKeys";
import { Segmented } from "@/components/ui/Segmented";
import { BRUSH_MAX_KM, BRUSH_MIN_KM } from "@/lib/constants";
import { cx, formatCount } from "@/lib/utils";
import { selectActiveFaction, useWarStore } from "@/store/warStore";
import type { BrushSettings, StampKind, ToolId } from "@/types/war";
import { useInspectorStore } from "./panels/inspectorStore";

/*
 * Phones held upright only: what the tool in hand needs most, between the map and
 * the timeline. Without it, every change of brush size would cover half the map.
 */

const BRUSH_MODES: readonly { value: BrushSettings["mode"]; label: ReactNode }[] = [
  { value: "paint", label: <Paintbrush size={17} aria-label="Paint" /> },
  { value: "erase", label: <Eraser size={17} aria-label="Erase" /> },
];

/** Radius grows with the square of the slider: small brushes need the finest control. */
const RADIUS_STEPS = 100;
function toStep(km: number): number {
  return Math.sqrt((km - BRUSH_MIN_KM) / (BRUSH_MAX_KM - BRUSH_MIN_KM)) * RADIUS_STEPS;
}
function toRadius(step: number): number {
  const km = BRUSH_MIN_KM + (step / RADIUS_STEPS) ** 2 * (BRUSH_MAX_KM - BRUSH_MIN_KM);
  return Math.round(km / 5) * 5;
}

function OptionsButton({ label, icon }: { label: string; icon?: ReactNode }) {
  const setInspector = useInspectorStore((s) => s.setInspector);
  return (
    <IconButton label={label} onClick={() => setInspector({ sheetOpen: true })}>
      {icon ?? <SlidersHorizontal size={17} aria-hidden />}
    </IconButton>
  );
}

function QuickBrush() {
  const brush = useWarStore((s) => s.brush);
  const setBrush = useWarStore((s) => s.setBrush);
  const step = toStep(brush.radiusKm);
  return (
    <>
      <Segmented
        label="Brush mode"
        value={brush.mode}
        options={BRUSH_MODES}
        onChange={(mode) => setBrush({ mode })}
        className="shrink-0"
      />
      <input
        type="range"
        aria-label="Brush radius"
        aria-valuetext={`${brush.radiusKm} km`}
        min={0}
        max={RADIUS_STEPS}
        step={1}
        value={step}
        onChange={(e) => setBrush({ radiusKm: toRadius(Number(e.target.value)) })}
        className="slider min-w-0 flex-1"
        style={{ "--fill": `${step}%` } as CSSProperties}
      />
      <output className="w-14 shrink-0 text-right text-[13px] font-medium tabular-nums">
        {brush.radiusKm} km
      </output>
    </>
  );
}

function QuickCountry() {
  const faction = useWarStore(selectActiveFaction);
  if (!faction) return null;
  return (
    <>
      <p className="flex min-w-0 flex-1 items-center gap-2">
        <span className="shrink-0">Tap a country for</span>
        <FlagImage
          flag={faction.flag}
          fallbackColor={faction.fill}
          width={80}
          className="h-3.5 w-[21px]"
        />
        <span className="truncate font-medium text-white">{faction.name}</span>
      </p>
      <OptionsButton label="Search countries" icon={<Search size={17} aria-hidden />} />
    </>
  );
}

function QuickTroops() {
  const { value, opposingValue, paired } = useWarStore((s) => s.troopTool);
  return (
    <>
      <p className="min-w-0 flex-1 truncate">
        Tap a front to place{" "}
        <span className="font-medium text-white tabular-nums">
          {formatCount(value)}
          {paired && ` vs ${formatCount(opposingValue)}`}
        </span>
      </p>
      <OptionsButton label="Troop counter options" />
    </>
  );
}

const STAMP_KINDS = Object.keys(BATTLE_ICONS) as StampKind[];

function QuickStamps() {
  const stampKind = useWarStore((s) => s.stampKind);
  const setStampKind = useWarStore((s) => s.setStampKind);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector('[aria-checked="true"]')?.scrollIntoView({ inline: "nearest" });
  }, [stampKind]);
  return (
    <div
      ref={ref}
      role="radiogroup"
      aria-label="Stamp"
      onKeyDown={radioKeys}
      className="quickbar__strip"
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
            aria-label={label}
            tabIndex={checked ? 0 : -1}
            onClick={() => setStampKind(kind)}
            className={cx(
              "grid h-10 w-11 shrink-0 place-items-center rounded-control",
              checked && "bg-chrome-700 outline-1 -outline-offset-1 outline-white/70",
            )}
          >
            <Icon size={26} />
          </button>
        );
      })}
    </div>
  );
}

function QuickPan() {
  return <p className="min-w-0 flex-1 truncate">Drag to move. Pinch to zoom, twist to turn.</p>;
}

const BARS: Record<ToolId, () => ReactNode> = {
  pan: QuickPan,
  country: QuickCountry,
  brush: QuickBrush,
  troops: QuickTroops,
  stamp: QuickStamps,
};

export function QuickBar() {
  const Bar = BARS[useWarStore((s) => s.tool)];
  return (
    <div role="group" aria-label="Tool options" className="quickbar">
      <Bar />
    </div>
  );
}
