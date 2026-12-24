"use client";

import type { ReactNode } from "react";
import { Segmented } from "@/components/ui/Segmented";
import { Switch } from "@/components/ui/Switch";
import { type Graphics, useGraphics } from "@/lib/renderQuality";
import { cx } from "@/lib/utils";
import { useWarStore } from "@/store/warStore";
import type { ProjectionMode } from "@/types/war";
import { CommitField } from "./fields";
import { useInspectorStore } from "./inspectorStore";
import { PropertyRow, Section } from "./layout";

const GRAPHICS: readonly { value: Graphics; label: string; title: string }[] = [
  { value: "auto", label: "Auto", title: "Sharp, and lighter when the map stutters" },
  { value: "sharp", label: "Sharp", title: "Always full resolution" },
  { value: "fast", label: "Fast", title: "Lower resolution, for slow devices" },
];

const PROJECTIONS: readonly { value: ProjectionMode; label: string }[] = [
  { value: "mercator", label: "Mercator" },
  { value: "globe", label: "Globe" },
];

function parseRate(text: string): number | null {
  const value = Number(text.trim().replace(",", "."));
  return text.trim() !== "" && value >= 0 && value <= 1000 ? Math.round(value * 100) / 100 : null;
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={title} className="grid gap-2">
      <h3 aria-hidden className="text-xs text-chrome-400">
        {title}
      </h3>
      {children}
    </div>
  );
}

function RateField({
  label,
  value,
  disabled,
  onCommit,
}: {
  label: string;
  value: number;
  disabled: boolean;
  onCommit(value: number): void;
}) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_72px] items-start gap-2">
      <span
        aria-hidden
        className={cx("field-label text-[13px] text-chrome-300", disabled && "opacity-40")}
      >
        {label}
      </span>
      <CommitField
        label={`${label}, casualties per square kilometre`}
        value={value}
        format={String}
        parse={parseRate}
        onCommit={onCommit}
        invalidMessage="0 to 1000"
        disabled={disabled}
        inputMode="decimal"
        className="text-right tabular-nums"
      />
    </div>
  );
}

/** Kept per device, not in the project. */
export function GraphicsChoice() {
  const graphics = useGraphics((s) => s.graphics);
  const setGraphics = useGraphics((s) => s.setGraphics);
  return (
    <PropertyRow label="Graphics">
      <Segmented
        label="Graphics quality"
        value={graphics}
        options={GRAPHICS}
        onChange={setGraphics}
        className="w-full"
      />
    </PropertyRow>
  );
}

export function SettingsPanel() {
  const settings = useWarStore((s) => s.settings);
  const setSettings = useWarStore((s) => s.setSettings);
  const open = useInspectorStore((s) => s.settingsOpen);
  const setInspector = useInspectorStore((s) => s.setInspector);

  return (
    <Section
      title="Map and playback"
      open={open}
      onToggle={(settingsOpen) => setInspector({ settingsOpen })}
    >
      <div className="grid gap-5">
        <Group title="Map">
          <Segmented
            label="Projection"
            value={settings.projection}
            options={PROJECTIONS}
            onChange={(projection) => setSettings({ projection })}
            className="mb-1 w-full"
          />
          <Switch
            label="Clouds and vignette"
            checked={settings.showAtmosphere}
            onChange={(showAtmosphere) => setSettings({ showAtmosphere })}
          />
          <Switch
            label="Country borders"
            checked={settings.showBorders}
            onChange={(showBorders) => setSettings({ showBorders })}
          />
          <Switch
            label="Imagery credit in cinema mode"
            checked={settings.cinemaCredit}
            onChange={(cinemaCredit) => setSettings({ cinemaCredit })}
          />
          <GraphicsChoice />
        </Group>
        <Group title="Casualties">
          <Switch
            label="Count while painting"
            hint="Adds losses for every km² that changes hands."
            checked={settings.autoCasualties}
            onChange={(autoCasualties) => setSettings({ autoCasualties })}
          />
          <RateField
            label="Attacker, per km²"
            value={settings.attackerLossPerKm2}
            disabled={!settings.autoCasualties}
            onCommit={(attackerLossPerKm2) => setSettings({ attackerLossPerKm2 })}
          />
          <RateField
            label="Defender, per km²"
            value={settings.defenderLossPerKm2}
            disabled={!settings.autoCasualties}
            onCommit={(defenderLossPerKm2) => setSettings({ defenderLossPerKm2 })}
          />
        </Group>
        <Group title="Playback">
          <Switch
            label="Animate fronts"
            hint="Off cuts straight from one keyframe to the next."
            checked={settings.morphFronts}
            onChange={(morphFronts) => setSettings({ morphFronts })}
          />
          <Switch
            label="Follow camera"
            hint="Moves to the view saved with each keyframe."
            checked={settings.followCamera}
            onChange={(followCamera) => setSettings({ followCamera })}
          />
        </Group>
      </div>
    </Section>
  );
}
