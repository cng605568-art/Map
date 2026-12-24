"use client";

import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type RefObject,
} from "react";
import { useShallow } from "zustand/react/shallow";
import { FlagImage } from "@/components/ui/FlagImage";
import { clamp, flagUrl, formatCount, parseCount } from "@/lib/utils";
import { leadFactionId, useWarStore, type WarStore } from "@/store/warStore";
import type { Faction, Flag, Keyframe, Scene } from "@/types/war";
import { InlineEdit } from "./InlineEdit";
import { RollingNumber } from "./RollingNumber";
import { useHudEditable, usePaintingAttribute } from "./useHudMode";
import "./hud.css";

const NO_FLAGS: Flag[] = [];
/** "8,888,888": roomy enough that the panel rarely has to grow at all. */
const MIN_DIGITS = 7;
/** Heights in HUD units (see hud.css), used to shrink rows that would leave the stage. */
const ROW_UNITS = 63;
const SUB_FLAG_LINE_UNITS = 31;
const SUB_FLAGS_PER_LINE = 9;
const TITLE_UNITS = 31;
/** Everything around the rows: the panel's own padding, its title, the stage's edge. */
const FRAME_UNITS = 90;
/** Share of the stage the panel may take, so it never reaches the credit line. */
const STAGE_SHARE = 0.87;

function digitCount(casualties: Scene["casualties"]): number {
  let max = 0;
  for (const value of Object.values(casualties)) max = Math.max(max, value);
  return String(Math.round(max)).length;
}

function widestKeyframe(keyframes: readonly Keyframe[]): number {
  return keyframes.reduce((max, k) => Math.max(max, digitCount(k.scene.casualties)), MIN_DIGITS);
}

interface SubFlag {
  key: string;
  flag: Flag;
  fallbackColor?: string;
}

/** Allies first, then vassals; a country listed as both is shown once. */
function collectSubFlags(allies: readonly Flag[], vassals: readonly Faction[]): SubFlag[] {
  const result = new Map<string, SubFlag>();
  const add = (flag: Flag, ownKey: string, fallbackColor?: string) => {
    const key = flag.src ?? flag.code ?? ownKey;
    if (!result.has(key)) result.set(key, { key, flag, fallbackColor });
  };
  for (const flag of allies) add(flag, flag.id);
  for (const vassal of vassals) add(vassal.flag, vassal.id, vassal.fill);
  return [...result.values()];
}

interface LeadRowProps {
  faction: Faction;
  vassals: Faction[];
  reserve: string;
  editable: boolean;
}

const LeadRow = memo(function LeadRow({ faction, vassals, reserve, editable }: LeadRowProps) {
  const { id } = faction;
  const allies = useWarStore(useShallow((s) => s.scene.allies[id] ?? NO_FLAGS));
  const setCasualties = useWarStore((s) => s.setCasualties);
  const select = useCallback((s: WarStore) => s.scene.casualties[id] ?? 0, [id]);
  const subFlags = useMemo(() => collectSubFlags(allies, vassals), [allies, vassals]);

  return (
    <li>
      <div className="hud-lead">
        <span className="hud-flag">
          <span
            aria-hidden
            className="hud-flag-key"
            style={{ background: faction.fill, borderColor: faction.border }}
          />
          <span className="hud-flag-image">
            <FlagImage
              flag={faction.flag}
              fallbackColor={faction.fill}
              className="h-full w-full"
            />
          </span>
        </span>
        <span className="hud-count hud-text" data-reserve={reserve}>
          {editable ? (
            <InlineEdit
              label={`${faction.name} casualties`}
              getText={() => formatCount(select(useWarStore.getState()))}
              parse={parseCount}
              onCommit={(value) => setCasualties(id, value)}
              invalidHint="Use a number like 1,648,118 or 1.6m."
            >
              <RollingNumber select={select} />
            </InlineEdit>
          ) : (
            <span>
              <RollingNumber select={select} />
            </span>
          )}
        </span>
      </div>
      {subFlags.length > 0 && (
        <ul
          className="hud-subflags"
          style={{ "--per-line": flagsPerLine(subFlags.length) } as CSSProperties}
        >
          {subFlags.map(({ key, flag, fallbackColor }) => (
            <li key={key} className="hud-subflag">
              <FlagImage
                flag={flag}
                width={80}
                fallbackColor={fallbackColor}
                className="h-full w-full"
              />
            </li>
          ))}
        </ul>
      )}
    </li>
  );
});

interface LeadGroup {
  lead: Faction;
  vassals: Faction[];
}

/** Height of the rows at full size, in HUD units. */
function rowUnits(rows: readonly LeadGroup[], allies: Scene["allies"]): number {
  let units = 0;
  for (const { lead, vassals } of rows) {
    const flags = (allies[lead.id]?.length ?? 0) + vassals.length;
    units += ROW_UNITS + Math.ceil(flags / SUB_FLAGS_PER_LINE) * SUB_FLAG_LINE_UNITS;
  }
  return units;
}

/** Flags in each line, so that two lines come out even instead of leaving a stray one. */
function flagsPerLine(count: number): number {
  return Math.ceil(count / Math.ceil(count / SUB_FLAGS_PER_LINE));
}

/**
 * Tells the date how much width is taken, through a custom property on the stage,
 * and returns the height the rows may use, in HUD units.
 */
function usePanelMeasure(ref: RefObject<HTMLElement | null>, mounted: boolean): number {
  const [room, setRoom] = useState(850);

  useLayoutEffect(() => {
    const panel = ref.current;
    const stage = panel?.parentElement;
    if (!mounted || !panel || !stage) return;
    const measure = () => {
      stage.style.setProperty("--casualties-width", `${panel.offsetWidth}px`);
      const title = panel.querySelector("h2");
      const unit = title ? parseFloat(getComputedStyle(title).fontSize) / TITLE_UNITS : 0;
      if (unit > 0) setRoom(Math.round((stage.clientHeight / unit) * STAGE_SHARE - FRAME_UNITS));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(panel);
    observer.observe(stage);
    return () => {
      observer.disconnect();
      stage.style.removeProperty("--casualties-width");
    };
  }, [ref, mounted]);

  return room;
}

/** A flag that joins halfway through a clip has to be there on its first frame. */
function usePreloadedFlags(keyframes: readonly Keyframe[]): void {
  const cache = useRef(new Map<string, HTMLImageElement>());

  useEffect(() => {
    for (const { scene } of keyframes) {
      for (const flag of Object.values(scene.allies).flat()) {
        const url = flagUrl(flag, 80);
        if (!url || cache.current.has(url)) continue;
        const image = new Image();
        image.src = url;
        cache.current.set(url, image);
      }
    }
  }, [keyframes]);
}

export function CasualtiesPanel() {
  const factions = useWarStore((s) => s.factions);
  const keyframes = useWarStore((s) => s.keyframes);
  const sceneDigits = useWarStore((s) => digitCount(s.scene.casualties));
  const editable = useHudEditable();
  const painting = usePaintingAttribute();

  const rows = useMemo<LeadGroup[]>(
    () =>
      factions
        .filter((f) => f.hudVisible && leadFactionId(factions, f.id) === f.id)
        .map((lead) => ({
          lead,
          vassals: factions.filter(
            (f) => f.id !== lead.id && leadFactionId(factions, f.id) === lead.id,
          ),
        })),
    [factions],
  );
  const units = useWarStore((s) => rowUnits(rows, s.scene.allies));
  const panelRef = useRef<HTMLElement>(null);
  const room = usePanelMeasure(panelRef, rows.length > 0);
  const density = clamp(room / units, 0.4, 1);
  usePreloadedFlags(keyframes);
  const keyframeDigits = useMemo(() => widestKeyframe(keyframes), [keyframes]);
  const reserve = formatCount(Number("8".repeat(Math.max(keyframeDigits, sceneDigits))));

  if (rows.length === 0) return null;

  return (
    <section
      ref={panelRef}
      aria-label="Casualties"
      className="hud hud-casualties border border-white/25 bg-slate-950/70 shadow-2xl backdrop-blur-md"
      style={{ "--k": density } as CSSProperties}
      {...painting}
    >
      <h2 className="hud-title font-bold text-white [text-shadow:_0_2px_4px_rgb(0_0_0_/_95%)]">
        Casualties:
      </h2>
      <ul className="hud-rows">
        {rows.map(({ lead, vassals }) => (
          <LeadRow
            key={lead.id}
            faction={lead}
            vassals={vassals}
            reserve={reserve}
            editable={editable}
          />
        ))}
      </ul>
    </section>
  );
}
