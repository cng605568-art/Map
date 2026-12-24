"use client";

import { ArrowDown, ArrowUp, ChevronDown, Plus, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { FlagImage } from "@/components/ui/FlagImage";
import { IconButton } from "@/components/ui/IconButton";
import { Switch } from "@/components/ui/Switch";
import { countryFlag, DEFAULT_FACTIONS, FACTION_PALETTE } from "@/lib/constants";
import { flagForName } from "@/lib/flags";
import { lighten } from "@/lib/utils";
import { leadFactionId, useWarStore } from "@/store/warStore";
import type { Faction, Flag } from "@/types/war";
import { siblingOf, swapFactions } from "./factionOrder";
import { ColorField, CommitField, CountField } from "./fields";
import { FlagPicker } from "./FlagPicker";
import { useInspectorStore } from "./inspectorStore";
import { Hint, PropertyRow } from "./layout";

const FILL_PRESETS_ID = "faction-fill-presets";
const BORDER_PRESETS_ID = "faction-border-presets";
const NO_ALLIES: readonly Flag[] = [];

/** Whether nobody has chosen its flag yet: a new faction, or one of the three a blank map has. */
function hasPlaceholderFlag({ name, flag }: Faction): boolean {
  if (flag.code === null && flag.src === null) return true;
  return DEFAULT_FACTIONS.some((f) => f.name === name && f.flag.id === flag.id);
}

/** A new name, along with the flag when that is the name of a country. */
function rename(faction: Faction, name: string): Partial<Faction> {
  const match = hasPlaceholderFlag(faction) ? flagForName(name) : null;
  return match ? { name, flag: countryFlag(match.code, match.name) } : { name };
}

/** The palette's own pair when there is one, otherwise a brighter tint of the fill. */
function matchingBorder(fill: string): string {
  return FACTION_PALETTE.find((c) => c.fill === fill.toLowerCase())?.border ?? lighten(fill, 0.4);
}

function FlagField({ faction }: { faction: Faction }) {
  const updateFaction = useWarStore((s) => s.updateFaction);
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Flag: ${faction.flag.label}. Change`}
        onClick={() => setOpen((o) => !o)}
        className="flex h-8 w-full items-center gap-2 rounded-control border border-white/12 bg-chrome-950 px-1.5 text-left text-[13px] transition-colors hover:border-white/25"
      >
        <FlagImage
          flag={faction.flag}
          fallbackColor={faction.fill}
          width={80}
          className="h-[18px] w-[27px]"
        />
        <span className="min-w-0 flex-1 truncate">{faction.flag.label}</span>
        <ChevronDown size={14} aria-hidden className="text-chrome-400" />
      </button>
      <FlagPicker
        open={open}
        onClose={close}
        anchorRef={anchorRef}
        title={`Flag of ${faction.name}`}
        pickedIds={[faction.flag.id]}
        onPick={(flag) => updateFaction(faction.id, { flag })}
      />
    </>
  );
}

function AlliesField({ faction }: { faction: Faction }) {
  const allies = useWarStore((s) => s.scene.allies[faction.id] ?? NO_ALLIES);
  const addAlly = useWarStore((s) => s.addAlly);
  const removeAlly = useWarStore((s) => s.removeAlly);
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  return (
    <div className="flex flex-wrap gap-1.5">
      {allies.map((flag) => (
        <button
          key={flag.id}
          type="button"
          aria-label={`Remove ${flag.label}`}
          data-tip={`Remove ${flag.label}`}
          onClick={() => removeAlly(faction.id, flag.id)}
          className="flex h-8 items-center gap-1 rounded-control border border-white/12 pr-1 pl-1.5 text-chrome-400 transition-colors hover:border-white/30 hover:text-white"
        >
          <FlagImage flag={flag} width={80} className="pointer-events-none h-4 w-6" />
          <X size={12} aria-hidden />
        </button>
      ))}
      <button
        ref={anchorRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="flex h-8 items-center gap-1.5 rounded-control border border-dashed border-white/20 px-2.5 text-[13px] text-chrome-300 transition-colors hover:border-white/40 hover:text-white"
      >
        <Plus size={14} aria-hidden />
        Add ally
      </button>
      <FlagPicker
        open={open}
        onClose={close}
        anchorRef={anchorRef}
        title={`Allies of ${faction.name}`}
        multiple
        pickedIds={allies.map((flag) => flag.id)}
        onPick={(flag) =>
          allies.some((ally) => ally.id === flag.id)
            ? removeAlly(faction.id, flag.id)
            : addAlly(faction.id, flag)
        }
      />
    </div>
  );
}

function OverlordField({ faction }: { faction: Faction }) {
  const factions = useWarStore((s) => s.factions);
  const updateFaction = useWarStore((s) => s.updateFaction);
  // Its own vassals are left out: the store refuses a loop anyway.
  const independent = factions.map((f) => (f.id === faction.id ? { ...f, overlordId: null } : f));
  const candidates = factions.filter(
    (f) => f.id !== faction.id && leadFactionId(independent, f.id) !== faction.id,
  );
  return (
    <div className="relative">
      <select
        aria-label="Vassal of"
        value={faction.overlordId ?? ""}
        onChange={(e) => {
          const overlordId = e.target.value || null;
          // A vassal's losses are counted under its overlord, so its own row goes away.
          updateFaction(faction.id, { overlordId, hudVisible: overlordId === null });
        }}
        className="h-8 w-full appearance-none truncate rounded-control border border-white/12 bg-chrome-950 pr-7 pl-2 text-[13px] text-chrome-100 transition-colors hover:border-white/25"
      >
        <option value="">Nobody</option>
        {candidates.map((f) => (
          <option key={f.id} value={f.id}>
            {f.name}
          </option>
        ))}
      </select>
      <ChevronDown
        size={14}
        aria-hidden
        className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 text-chrome-400"
      />
    </div>
  );
}

/** On its own because the count changes every frame while painting. */
function CasualtiesField({ faction }: { faction: Faction }) {
  const casualties = useWarStore((s) => s.scene.casualties[faction.id] ?? 0);
  const setCasualties = useWarStore((s) => s.setCasualties);
  return (
    <CountField
      label="Casualties"
      value={casualties}
      onCommit={(value) => setCasualties(faction.id, value)}
    />
  );
}

export function FactionEditor({ faction }: { faction: Faction }) {
  const factions = useWarStore((s) => s.factions);
  const hasLand = useWarStore((s) => Boolean(s.scene.territories[faction.id]));
  const updateFaction = useWarStore((s) => s.updateFaction);
  const clearTerritory = useWarStore((s) => s.clearTerritory);
  const removeFaction = useWarStore((s) => s.removeFaction);
  const toast = useWarStore((s) => s.toast);
  const isRenaming = useInspectorStore((s) => s.renamingFactionId === faction.id);
  const setInspector = useInspectorStore((s) => s.setInspector);
  const ref = useRef<HTMLDivElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    // The whole list item, so the faction's own row stays in view above the form.
    ref.current?.closest("li")?.scrollIntoView({ block: "nearest" });
  }, []);

  useEffect(() => {
    if (!isRenaming) return;
    nameRef.current?.focus();
    nameRef.current?.select();
    setInspector({ renamingFactionId: null });
  }, [isRenaming, setInspector]);

  const lead = factions.find((f) => f.id === leadFactionId(factions, faction.id));
  const above = siblingOf(factions, faction.id, -1);
  const below = siblingOf(factions, faction.id, 1);
  const border = matchingBorder(faction.fill);

  return (
    <div
      ref={ref}
      role="group"
      aria-label={`Edit ${faction.name}`}
      className="grid gap-1.5 border-y border-white/8 bg-chrome-850 px-4 py-3"
    >
      <datalist id={FILL_PRESETS_ID}>
        {FACTION_PALETTE.map((c) => (
          <option key={c.fill} value={c.fill} />
        ))}
      </datalist>
      <datalist id={BORDER_PRESETS_ID}>
        {FACTION_PALETTE.map((c) => (
          <option key={c.border} value={c.border} />
        ))}
      </datalist>

      <PropertyRow label="Name" align="start">
        <CommitField
          label="Name"
          value={faction.name}
          format={(name) => name}
          parse={(text) => text.trim().slice(0, 60) || null}
          invalidMessage="Give it a name"
          inputRef={nameRef}
          onCommit={(name) => updateFaction(faction.id, rename(faction, name))}
        />
      </PropertyRow>
      <PropertyRow label="Flag">
        <FlagField faction={faction} />
      </PropertyRow>
      <PropertyRow label="Fill" align="start">
        <ColorField
          label="Fill"
          value={faction.fill}
          presetsId={FILL_PRESETS_ID}
          onCommit={(fill) => updateFaction(faction.id, { fill })}
        />
      </PropertyRow>
      <PropertyRow label="Border" align="start">
        <div className="flex items-start gap-1">
          <div className="min-w-0 flex-1">
            <ColorField
              label="Border"
              value={faction.border}
              presetsId={BORDER_PRESETS_ID}
              onCommit={(next) => updateFaction(faction.id, { border: next })}
            />
          </div>
          {faction.border.toLowerCase() !== border && (
            <Button
              variant="quiet"
              title="Use a brighter version of the fill"
              onClick={() => updateFaction(faction.id, { border })}
              className="!px-2"
            >
              Match
            </Button>
          )}
        </div>
      </PropertyRow>
      <PropertyRow label="Vassal of">
        <OverlordField faction={faction} />
      </PropertyRow>
      {lead && lead.id !== faction.id ? (
        <Hint className="py-1">
          Its losses count for {lead.name}, and its flag shows in that casualty row.
        </Hint>
      ) : (
        <Switch
          label="Show in casualties"
          checked={faction.hudVisible}
          onChange={(hudVisible) => updateFaction(faction.id, { hudVisible })}
        />
      )}
      {faction.hudVisible && lead?.id === faction.id && (
        <>
          <PropertyRow label="Casualties" align="start">
            <CasualtiesField faction={faction} />
          </PropertyRow>
          <PropertyRow label="Allies" align="start">
            <AlliesField faction={faction} />
          </PropertyRow>
        </>
      )}

      <div className="mt-1 flex items-center gap-1">
        <IconButton
          label="Move up"
          size="sm"
          disabled={!above}
          onClick={() => above && swapFactions(faction.id, above.id)}
          className="row-action -ml-1.5"
        >
          <ArrowUp size={16} aria-hidden />
        </IconButton>
        <IconButton
          label="Move down"
          size="sm"
          disabled={!below}
          onClick={() => below && swapFactions(faction.id, below.id)}
          className="row-action"
        >
          <ArrowDown size={16} aria-hidden />
        </IconButton>
        <span className="flex-1" />
        <Button variant="quiet" disabled={!hasLand} onClick={() => clearTerritory(faction.id)}>
          Clear land
        </Button>
        <Button
          variant="danger"
          disabled={factions.length <= 1}
          title={factions.length <= 1 ? "A map needs at least one faction" : undefined}
          onClick={() => {
            removeFaction(faction.id);
            setInspector({ editingFactionId: null });
            toast("info", `${faction.name} deleted. Undo brings it back.`);
          }}
        >
          Delete
        </Button>
      </div>
    </div>
  );
}
