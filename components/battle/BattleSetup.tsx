"use client";

import { Dices, Plus, Swords, Trash2, X } from "lucide-react";
import { useState, type CSSProperties } from "react";
import { Button } from "@/components/ui/Button";
import { FlagImage } from "@/components/ui/FlagImage";
import { IconButton } from "@/components/ui/IconButton";
import { Segmented } from "@/components/ui/Segmented";
import { Switch } from "@/components/ui/Switch";
import type { BattleBalance, BattleLength, BattleMode } from "@/lib/battle/types";
import { cx, formatCount } from "@/lib/utils";
import { canMakeVideos } from "@/lib/video/format";
import { MAX_SIDES, type BattleSideSetup, setFightSound, useBattleStore } from "@/store/battleStore";
import { useMapStore } from "@/store/mapStore";
import {
  BATTLE_SECONDS,
  addSide,
  countryName,
  drawLots,
  flagFor,
  nameOf,
  removeCountry,
  removeSide,
  renameSide,
  setActiveSide,
  setBattleMode,
  startBattle,
  troopsFor,
} from "./battleActions";
import { CountryPicker } from "./CountryPicker";
import { VideoChoices } from "./BattleVideo";

const MODES: readonly { value: BattleMode; label: string }[] = [
  { value: "duel", label: "Two countries" },
  { value: "alliance", label: "Alliances" },
];
const BALANCES: readonly { value: BattleBalance; label: string; title: string }[] = [
  { value: "real", label: "Real", title: "Armies sized by population and economy" },
  { value: "even", label: "Even", title: "Every side gets the same army" },
];
const LENGTHS: readonly { value: BattleLength; label: string }[] = [
  { value: "short", label: `${BATTLE_SECONDS.short} s` },
  { value: "medium", label: `${BATTLE_SECONDS.medium} s` },
  { value: "long", label: `${BATTLE_SECONDS.long} s` },
];

function colorsOf(side: BattleSideSetup): CSSProperties {
  return { "--side": side.border, "--side-fill": side.fill } as CSSProperties;
}

function troopsOfSide(side: BattleSideSetup): number {
  return side.countryIds.reduce((sum, id) => sum + troopsFor(id), 0);
}

function DuelSlot({ side, index }: { side: BattleSideSetup; index: number }) {
  const isActive = useBattleStore((s) => s.activeSide === index);
  // Read so that the figures appear once they have loaded.
  const hasStats = useBattleStore((s) => s.stats !== null);
  const [id] = side.countryIds;
  return (
    <div className={cx("duel-slot", isActive && "is-active")} style={colorsOf(side)}>
      <button
        type="button"
        aria-pressed={isActive}
        className="duel-slot__main"
        onClick={() => setActiveSide(index)}
      >
        {id ? (
          <>
            <FlagImage flag={flagFor(id)} className="duel-slot__flag" />
            <span className="duel-slot__name">{countryName(id)}</span>
            <span className="text-xs text-chrome-300 tabular-nums">
              {hasStats ? `${formatCount(troopsFor(id))} troops` : " "}
            </span>
          </>
        ) : (
          <>
            <span aria-hidden className="duel-slot__flag duel-slot__flag--empty" />
            <span className="duel-slot__name text-chrome-300">
              {index === 0 ? "First country" : "Second country"}
            </span>
            <span className="text-xs text-chrome-400">{isActive ? "Pick on the map" : " "}</span>
          </>
        )}
      </button>
      {id && (
        <IconButton
          label={`Remove ${countryName(id)}`}
          size="sm"
          className="duel-slot__remove"
          onClick={() => {
            removeCountry(id);
            setActiveSide(index);
          }}
        >
          <X size={14} aria-hidden />
        </IconButton>
      )}
    </div>
  );
}

function SideName({ side, index }: { side: BattleSideSetup; index: number }) {
  const [draft, setDraft] = useState<string | null>(null);
  const { name } = side;
  return (
    <input
      aria-label={`Name of side ${index + 1}`}
      value={draft ?? name}
      maxLength={40}
      spellCheck={false}
      autoComplete="off"
      enterKeyHint="done"
      className="battle-side__name"
      onFocus={(e) => {
        setActiveSide(index);
        e.currentTarget.select();
      }}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        if (draft !== null && draft !== name) renameSide(index, draft);
        setDraft(null);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          e.stopPropagation();
          setDraft(null);
        }
      }}
    />
  );
}

function AllianceSide({ side, index }: { side: BattleSideSetup; index: number }) {
  const isActive = useBattleStore((s) => s.activeSide === index);
  const canRemove = useBattleStore((s) => s.sides.length > 2);
  const hasStats = useBattleStore((s) => s.stats !== null);
  const isEmpty = side.countryIds.length === 0;
  return (
    <section
      aria-label={side.name}
      className={cx("battle-side", isActive && "is-active")}
      style={colorsOf(side)}
    >
      <div className="flex items-center gap-2">
        <button
          type="button"
          aria-pressed={isActive}
          aria-label={`Pick countries for ${side.name}`}
          className="battle-side__chip"
          onClick={() => setActiveSide(index)}
        />
        <SideName side={side} index={index} />
        <span className="shrink-0 text-xs text-chrome-300 tabular-nums">
          {hasStats && !isEmpty ? formatCount(troopsOfSide(side)) : ""}
        </span>
        {canRemove && (
          <IconButton label={`Remove ${side.name}`} size="sm" onClick={() => removeSide(index)}>
            <Trash2 size={14} aria-hidden />
          </IconButton>
        )}
      </div>
      {isEmpty ? (
        <button type="button" className="battle-side__empty" onClick={() => setActiveSide(index)}>
          {isActive ? "Tap countries on the map, or search." : "Select this side to add countries."}
        </button>
      ) : (
        <ul className="flex flex-wrap gap-1.5">
          {side.countryIds.map((id) => (
            <li key={id}>
              <button
                type="button"
                aria-label={`Remove ${countryName(id)}`}
                className="battle-chip"
                onClick={() => removeCountry(id)}
              >
                <FlagImage flag={flagFor(id)} width={80} className="h-3.5 w-[21px]" />
                <span className="truncate">{countryName(id)}</span>
                <X size={12} aria-hidden className="shrink-0 text-chrome-400" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** How the armies compare before a shot is fired. */
function StrengthBar() {
  const sides = useBattleStore((s) => s.sides);
  const isEven = useBattleStore((s) => s.balance === "even");
  const hasStats = useBattleStore((s) => s.stats !== null);
  const armies = sides
    .filter((side) => side.countryIds.length > 0)
    .map((side) => ({ side, troops: isEven ? 1 : troopsOfSide(side) }));
  if (!hasStats || armies.length < 2) return null;
  const total = armies.reduce((sum, { troops }) => sum + troops, 0) || 1;
  const shares = armies.map(({ side, troops }) => ({ side, percent: (troops / total) * 100 }));
  return (
    <div
      role="img"
      aria-label={shares
        .map(({ side, percent }) => `${nameOf(side)} ${Math.round(percent)}%`)
        .join(", ")}
      className="battle-bar"
    >
      {shares.map(({ side, percent }) => (
        <span key={side.id} style={{ ...colorsOf(side), flexGrow: Math.max(percent, 3) }}>
          {percent >= 14 ? `${Math.round(percent)}%` : ""}
        </span>
      ))}
    </div>
  );
}

function Option({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[64px_minmax(0,1fr)] items-center gap-2">
      <span aria-hidden className="text-[13px] text-chrome-300">
        {label}
      </span>
      {children}
    </div>
  );
}

function AutoVideo() {
  const autoVideo = useBattleStore((s) => s.autoVideo);
  const isPossible = canMakeVideos();
  return (
    <div className="grid gap-2 border-t border-white/10 pt-3">
      <Switch
        label="Create video"
        hint={
          isPossible
            ? "Turns the battle into a 16:9 video that you can download."
            : "This browser cannot write videos. Chrome and Edge can."
        }
        checked={autoVideo && isPossible}
        disabled={!isPossible}
        onChange={(next) => useBattleStore.setState({ autoVideo: next })}
      />
      {autoVideo && isPossible && <VideoChoices />}
    </div>
  );
}

/** Stands above the video, which has the fights in it too. */
function FightChoice() {
  const showFights = useBattleStore((s) => s.showFights);
  const fightSound = useBattleStore((s) => s.fightSound);
  return (
    <div className="grid gap-2 border-t border-white/10 pt-3">
      <Switch
        label="Fight scenes"
        hint="At the big moments, zooms in on soldiers, tanks and bombers. Shows blood."
        checked={showFights}
        onChange={(next) => useBattleStore.setState({ showFights: next })}
      />
      {showFights && (
        <Switch
          label="Sound"
          hint="Lets you hear them, in videos too."
          checked={fightSound}
          onChange={setFightSound}
        />
      )}
    </div>
  );
}

export function BattleSetup() {
  const { mode, sides, balance, length, error } = useBattleStore();
  const hasStats = useBattleStore((s) => s.stats !== null);
  // Names and flags come from the country file.
  const hasCountries = useMapStore((s) => s.countries !== null);
  const ready = sides.filter((side) => side.countryIds.length > 0).length >= 2;

  return (
    <>
      <div className="battle-body">
        <Segmented
          label="Kind of battle"
          value={mode}
          options={MODES}
          onChange={setBattleMode}
          className="w-full"
        />
        {error && (
          <p role="alert" className="battle-error">
            {error}
          </p>
        )}
        {mode === "duel" ? (
          <div className="duel">
            {sides.slice(0, 2).map((side, i) => (
              <DuelSlot key={side.id} side={side} index={i} />
            ))}
            <span aria-hidden className="duel__versus">
              vs
            </span>
          </div>
        ) : null}
        <CountryPicker />
        {mode === "alliance" && (
          <div className="grid grid-cols-[minmax(0,1fr)] gap-2">
            {sides.map((side, i) => (
              <AllianceSide key={side.id} side={side} index={i} />
            ))}
            {sides.length < MAX_SIDES && (
              <Button icon={<Plus size={15} aria-hidden />} onClick={addSide}>
                Add alliance
              </Button>
            )}
          </div>
        )}
        <StrengthBar />
        <div className="grid gap-2">
          <Option label="Armies">
            <Segmented
              label="Army sizes"
              value={balance}
              options={BALANCES}
              onChange={(next) => useBattleStore.setState({ balance: next })}
              className="w-full"
            />
          </Option>
          <Option label="Length">
            <Segmented
              label="Length of the battle"
              value={length}
              options={LENGTHS}
              onChange={(next) => useBattleStore.setState({ length: next })}
              className="w-full"
            />
          </Option>
        </div>
        <p className="text-xs leading-[1.45] text-chrome-400">
          {balance === "real"
            ? "Army sizes are estimated from population and economy. Luck still counts."
            : "Every side starts with the same number of troops."}
        </p>
        <FightChoice />
        <AutoVideo />
      </div>
      <div className="battle-footer">
        <Button
          icon={<Dices size={16} aria-hidden />}
          disabled={!hasStats || !hasCountries}
          title="Draw neighbours of similar strength"
          onClick={drawLots}
        >
          Random
        </Button>
        <Button
          variant="accent"
          icon={<Swords size={16} aria-hidden />}
          disabled={!ready || !hasCountries}
          className="flex-1"
          onClick={() => void startBattle()}
        >
          Start battle
        </Button>
      </div>
    </>
  );
}
