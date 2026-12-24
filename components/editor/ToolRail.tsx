"use client";

import {
  Flag as FlagIcon,
  Hand,
  Paintbrush,
  Redo2,
  SlidersHorizontal,
  Swords,
  Undo2,
  Users,
  type LucideIcon,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { FlagImage } from "@/components/ui/FlagImage";
import { IconButton } from "@/components/ui/IconButton";
import { Popover } from "@/components/ui/Popover";
import { radioKeys } from "@/components/ui/radioKeys";
import { PHONE_QUERY, useMediaQuery } from "@/components/ui/useMediaQuery";
import { cx } from "@/lib/utils";
import { selectActiveFaction, useWarStore } from "@/store/warStore";
import type { ToolId } from "@/types/war";
import { Key } from "./panels/layout";
import { INSPECTOR_ID, INSPECTOR_TOGGLE_ID, useInspectorStore } from "./panels/inspectorStore";
import { usePopoverFocus } from "./panels/usePopoverFocus";
import { commandShortcut, isApple } from "./projectActions";
import "./editor.css";

interface Tool {
  id: ToolId;
  label: string;
  /** Printed under the icon on a phone. */
  short: string;
  shortcut: string;
  Icon: LucideIcon;
}

const TOOLS: readonly Tool[] = [
  { id: "pan", label: "Navigate", short: "Move", shortcut: "V", Icon: Hand },
  { id: "country", label: "Assign countries", short: "Assign", shortcut: "C", Icon: FlagIcon },
  { id: "brush", label: "Brush", short: "Brush", shortcut: "B", Icon: Paintbrush },
  { id: "troops", label: "Troop counters", short: "Troops", shortcut: "T", Icon: Users },
  { id: "stamp", label: "Battle stamps", short: "Stamps", shortcut: "S", Icon: Swords },
];

function ToolButtons() {
  const tool = useWarStore((s) => s.tool);
  const setTool = useWarStore((s) => s.setTool);
  const ref = useRef<HTMLDivElement>(null);

  // On a short window the rail scrolls, and shortcuts can pick a tool out of view.
  useEffect(() => {
    ref.current?.querySelector('[aria-checked="true"]')?.scrollIntoView({ block: "nearest" });
  }, [tool]);

  return (
    <div
      ref={ref}
      role="radiogroup"
      aria-label="Tool"
      aria-orientation="vertical"
      onKeyDown={radioKeys}
      className="rail-group"
    >
      {TOOLS.map(({ id, label, short, shortcut, Icon }) => (
        <IconButton
          key={id}
          label={label}
          data-short={short}
          shortcut={shortcut}
          size="lg"
          active={tool === id}
          role="radio"
          aria-checked={tool === id}
          aria-pressed={undefined}
          tabIndex={tool === id ? 0 : -1}
          onClick={() => setTool(id)}
        >
          <Icon size={18} aria-hidden />
        </IconButton>
      ))}
    </div>
  );
}

function HistoryButtons() {
  const playing = useWarStore((s) => s.playback.status === "playing");
  const canUndo = useWarStore((s) => s.past.length > 0);
  const canRedo = useWarStore((s) => s.future.length > 0);
  const undo = useWarStore((s) => s.undo);
  const redo = useWarStore((s) => s.redo);
  return (
    <div className="rail-group rail-group--history">
      <IconButton
        label="Undo"
        shortcut={commandShortcut("Z")}
        size="lg"
        disabled={!canUndo || playing}
        onClick={undo}
      >
        <Undo2 size={18} aria-hidden />
      </IconButton>
      <IconButton
        label="Redo"
        shortcut={isApple() ? "⇧⌘Z" : "Ctrl+Y"}
        size="lg"
        disabled={!canRedo || playing}
        onClick={redo}
      >
        <Redo2 size={18} aria-hidden />
      </IconButton>
    </div>
  );
}

/** Listed in project order, because that is what the number keys follow. */
function FactionMenu({ onDone }: { onDone(): void }) {
  const factions = useWarStore((s) => s.factions);
  const activeId = useWarStore((s) => s.activeFactionId);
  const setActiveFaction = useWarStore((s) => s.setActiveFaction);
  const ref = useRef<HTMLDivElement>(null);
  usePopoverFocus(ref, '[aria-pressed="true"]');
  return (
    <div
      ref={ref}
      role="group"
      aria-label="Factions"
      className="grid max-h-[min(420px,calc(100dvh-32px))] grid-cols-[minmax(0,1fr)] overflow-y-auto"
      onKeyDown={(e) => {
        // Global shortcuts stand down inside popovers, so the digits are handled here.
        const index = Number(e.key) - 1;
        const faction = e.ctrlKey || e.metaKey || e.altKey ? undefined : factions[index];
        if (!faction) return;
        e.preventDefault();
        setActiveFaction(faction.id);
        onDone();
      }}
    >
      {factions.map((faction, index) => {
        const active = faction.id === activeId;
        return (
          <button
            key={faction.id}
            type="button"
            aria-pressed={active}
            onClick={() => {
              setActiveFaction(faction.id);
              onDone();
            }}
            className={cx(
              "faction-row menu-row flex h-9 items-center gap-2 px-2 text-left text-[13px]",
              active && "is-active",
            )}
            style={
              {
                "--faction-fill": faction.fill,
                "--faction-border": faction.border,
              } as CSSProperties
            }
          >
            <span aria-hidden className="faction-chip" />
            <FlagImage
              flag={faction.flag}
              fallbackColor={faction.fill}
              width={80}
              className="pointer-events-none h-[18px] w-[27px]"
            />
            <span className={cx("min-w-0 flex-1 truncate", active && "font-semibold text-white")}>
              {faction.name}
            </span>
            {index < 9 && (
              <span className="mouse-only">
                <Key>{index + 1}</Key>
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

function FactionSwitch() {
  const faction = useWarStore(selectActiveFaction);
  const isPhone = useMediaQuery(PHONE_QUERY);
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  if (!faction) return null;
  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Active faction: ${faction.name}. Switch`}
        data-short="Side"
        data-tip={`${faction.name}. Switch with 1 to 9`}
        onClick={() => setOpen((o) => !o)}
        className={cx(
          "grid size-10 place-items-center rounded-control transition-colors hover:bg-white/10 active:bg-white/18",
          open && "bg-white/10",
        )}
      >
        <span
          className="grid place-items-center rounded-[3px] p-[2px]"
          style={{ background: faction.border }}
        >
          <FlagImage
            flag={faction.flag}
            fallbackColor={faction.fill}
            width={80}
            className="pointer-events-none h-[18px] w-[27px] rounded-[1px]"
          />
        </span>
      </button>
      <Popover
        open={open}
        onClose={close}
        anchorRef={anchorRef}
        label="Switch faction"
        side={isPhone ? "top" : "right"}
        className="w-60 !p-1"
      >
        <FactionMenu
          onDone={() => {
            close();
            anchorRef.current?.focus();
          }}
        />
      </Popover>
    </>
  );
}

/** Narrow screens only: editor.css hides it where the inspector is always there. */
function InspectorToggle() {
  const open = useInspectorStore((s) => s.sheetOpen);
  const setInspector = useInspectorStore((s) => s.setInspector);
  return (
    <IconButton
      id={INSPECTOR_TOGGLE_ID}
      label="Inspector"
      data-short="Options"
      size="lg"
      aria-expanded={open}
      aria-controls={INSPECTOR_ID}
      onClick={() => setInspector({ sheetOpen: !open })}
      className="inspector-toggle"
    >
      <SlidersHorizontal size={18} aria-hidden />
    </IconButton>
  );
}

export function ToolRail() {
  return (
    <nav
      aria-label="Tools"
      data-tip-side="right"
      className="rail flex min-h-0 flex-col items-center border-r border-white/10 bg-chrome-900 [grid-area:rail]"
    >
      <div className="rail-scroll grid w-full min-h-0 flex-1 content-start justify-items-center gap-2 overflow-y-auto py-1">
        <ToolButtons />
        <hr className="w-6 border-white/12" />
        <HistoryButtons />
      </div>
      <div className="rail-group w-full border-t border-white/10 py-1">
        <FactionSwitch />
        <InspectorToggle />
      </div>
    </nav>
  );
}
