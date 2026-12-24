"use client";

import { ChevronDown, Plus } from "lucide-react";
import { memo, useMemo, type CSSProperties } from "react";
import { Button } from "@/components/ui/Button";
import { FlagImage } from "@/components/ui/FlagImage";
import { cx } from "@/lib/utils";
import { leadFactionId, useWarStore } from "@/store/warStore";
import type { Faction } from "@/types/war";
import { FactionEditor } from "./FactionEditor";
import { factionTree } from "./factionOrder";
import { useInspectorStore } from "./inspectorStore";
import { Section } from "./layout";
import { formatArea, useTerritoryAreas } from "./useTerritoryAreas";

interface FactionRowProps {
  faction: Faction;
  depth: number;
  area: string;
  active: boolean;
  editing: boolean;
}

/** `area` arrives as text so a front moving by a few km² does not re-render the row. */
const FactionRow = memo(function FactionRow({
  faction,
  depth,
  area,
  active,
  editing,
}: FactionRowProps) {
  const setActiveFaction = useWarStore((s) => s.setActiveFaction);
  const setInspector = useInspectorStore((s) => s.setInspector);
  return (
    <div
      className={cx("faction-row flex items-center pr-2", active && "is-active")}
      style={
        {
          "--faction-fill": faction.fill,
          "--faction-border": faction.border,
          paddingLeft: 16 + Math.min(depth, 3) * 18,
        } as CSSProperties
      }
    >
      <button
        type="button"
        aria-pressed={active}
        data-tip={faction.name}
        data-tip-truncated
        onClick={() => setActiveFaction(faction.id)}
        onDoubleClick={() =>
          setInspector({ editingFactionId: faction.id, renamingFactionId: faction.id })
        }
        className="flex h-9 min-w-0 flex-1 items-center gap-2 text-left"
      >
        <span aria-hidden className="faction-chip" />
        <FlagImage
          flag={faction.flag}
          fallbackColor={faction.fill}
          width={80}
          className="pointer-events-none h-[18px] w-[27px]"
        />
        <span
          className={cx(
            "min-w-0 flex-1 truncate text-[13px]",
            active ? "font-semibold text-white" : "text-chrome-100",
          )}
        >
          {faction.name}
        </span>
        <span className="shrink-0 text-xs tabular-nums text-chrome-400">{area}</span>
      </button>
      <button
        type="button"
        aria-expanded={editing}
        aria-label={`Edit ${faction.name}`}
        data-tip={editing ? "Close" : "Edit name, flag, colours and allies"}
        onClick={() => {
          if (!editing) setActiveFaction(faction.id);
          setInspector({ editingFactionId: editing ? null : faction.id });
        }}
        className="row-action ml-1 grid size-7 shrink-0 place-items-center rounded-control text-chrome-400 transition-colors hover:bg-white/10 hover:text-white active:bg-white/18"
      >
        <ChevronDown
          size={16}
          aria-hidden
          className={cx("transition-transform", editing && "rotate-180")}
        />
      </button>
    </div>
  );
});

export function FactionList() {
  const factions = useWarStore((s) => s.factions);
  const activeId = useWarStore((s) => s.activeFactionId);
  const addFaction = useWarStore((s) => s.addFaction);
  const editingId = useInspectorStore((s) => s.editingFactionId);
  const setInspector = useInspectorStore((s) => s.setInspector);
  const areas = useTerritoryAreas();
  const nodes = useMemo(() => factionTree(factions), [factions]);

  // Adding selects the newcomer, so "Add vassal" pressed twice must mean two
  // vassals of the same overlord, not a vassal of the vassal.
  const overlord = factions.find((f) => f.id === leadFactionId(factions, activeId));

  const add = (partial?: Partial<Omit<Faction, "id">>) => {
    const id = addFaction(partial);
    setInspector({ editingFactionId: id, renamingFactionId: id });
  };

  return (
    <Section title="Factions" flush>
      <ul>
        {nodes.map(({ faction, depth }) => {
          const editing = faction.id === editingId;
          return (
            <li key={faction.id}>
              <FactionRow
                faction={faction}
                depth={depth}
                area={formatArea(areas[faction.id] ?? 0)}
                active={faction.id === activeId}
                editing={editing}
              />
              {editing && <FactionEditor faction={faction} />}
            </li>
          );
        })}
      </ul>
      <div className="mt-2 grid grid-cols-2 gap-2 px-4">
        <Button icon={<Plus size={14} aria-hidden />} onClick={() => add()}>
          Add faction
        </Button>
        <Button
          icon={<Plus size={14} aria-hidden />}
          title={overlord ? `Adds a vassal of ${overlord.name}` : undefined}
          disabled={!overlord}
          onClick={() => overlord && add({ overlordId: overlord.id })}
        >
          Add vassal
        </Button>
      </div>
    </Section>
  );
}
