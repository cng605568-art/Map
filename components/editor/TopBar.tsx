"use client";

import {
  Clapperboard,
  Cloudy,
  Crosshair,
  Ellipsis,
  FilePlus,
  FolderOpen,
  Keyboard,
  Maximize,
  Minimize,
  PencilRuler,
  Redo2,
  Save,
  Swords,
  Undo2,
  type LucideIcon,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/Button";
import { IconButton } from "@/components/ui/IconButton";
import { Popover } from "@/components/ui/Popover";
import { Segmented } from "@/components/ui/Segmented";
import { Switch } from "@/components/ui/Switch";
import { PHONE_QUERY, useMediaQuery } from "@/components/ui/useMediaQuery";
import { enterBattle, leaveBattle } from "@/components/battle/battleActions";
import { enterFight, leaveFight } from "@/components/fight/fightActions";
import { APP_NAME } from "@/lib/constants";
import { cx } from "@/lib/utils";
import { useIsAway } from "@/hooks/useAway";
import { selectInBattle, useBattleStore } from "@/store/battleStore";
import { selectInFight, useFightStore } from "@/store/fightStore";
import { useWarStore } from "@/store/warStore";
import type { ProjectionMode } from "@/types/war";
import { BrandMark } from "./BrandMark";
import { fillPhoneScreen } from "./cinemaScreen";
import { NewProjectDialog, OpenProjectDialog } from "./NewProjectDialog";
import { NARROW_QUERY } from "./panels/inspectorStore";
import { GraphicsChoice } from "./panels/SettingsPanel";
import { commandShortcut, pickProjectFile, saveProject, useEditorUi } from "./projectActions";
import { ShortcutsDialog } from "./ShortcutsDialog";
import "./topbar.css";

const PROJECTIONS: readonly { value: ProjectionMode; label: string; title: string }[] = [
  { value: "mercator", label: "Mercator", title: "Flat map" },
  { value: "globe", label: "Globe", title: "Round globe" },
];

/** Land split by borders. The library has nothing that says it: a dashed square reads as a selection. */
function BordersIcon({ size }: { size: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinejoin="round"
      strokeLinecap="round"
      aria-hidden
    >
      <rect x="1.75" y="1.75" width="12.5" height="12.5" rx="1.5" />
      <path d="M7 1.75 5.75 5l2.5 2.75-1.5 3 .75 3.5M8.25 7.75l2.75-1 3.25 1.5" />
    </svg>
  );
}

function subscribeFullscreen(onChange: () => void): () => void {
  document.addEventListener("fullscreenchange", onChange);
  return () => document.removeEventListener("fullscreenchange", onChange);
}

function useFullscreen() {
  const active = useSyncExternalStore(
    subscribeFullscreen,
    () => document.fullscreenElement !== null,
    () => false,
  );
  const toggle = () => {
    const change = active
      ? document.exitFullscreen()
      : document.documentElement.requestFullscreen();
    change.catch(() => {
      useWarStore.getState().toast("error", "This browser did not allow full screen.");
    });
  };
  // iPhones have no page full screen at all, so the button would do nothing there.
  return { available: document.fullscreenEnabled, active, toggle };
}

/* ------------------------------------------------------------------ */
/* Project name                                                        */
/* ------------------------------------------------------------------ */

function ProjectName() {
  const name = useWarStore((s) => s.projectName);
  const setProjectName = useWarStore((s) => s.setProjectName);
  const [draft, setDraft] = useState<string | null>(null);
  const discard = useRef(false);
  const value = draft ?? name;

  const commit = () => {
    const next = value.trim().replace(/\s+/g, " ");
    if (!discard.current && next && next !== name) setProjectName(next);
    discard.current = false;
    setDraft(null);
  };

  return (
    <div className="project-name" data-tip="Rename project">
      <span aria-hidden className="project-name__sizer">
        {value || " "}
      </span>
      <input
        aria-label="Project name"
        value={value}
        maxLength={80}
        spellCheck={false}
        autoComplete="off"
        className="project-name__input"
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) e.currentTarget.blur();
          if (e.key === "Escape") {
            discard.current = true;
            e.currentTarget.blur();
          }
        }}
      />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Controls                                                            */
/* ------------------------------------------------------------------ */

function Divider() {
  return <span aria-hidden className="mx-1.5 h-5 w-px shrink-0 bg-white/12" />;
}

const MODES = [
  {
    value: "editor",
    title: "Paint fronts and build a time-lapse",
    label: (
      <>
        <PencilRuler size={15} aria-hidden /> Editor
      </>
    ),
  },
  {
    value: "battle",
    title: "Pick countries and watch them fight",
    label: (
      <>
        <Swords size={15} aria-hidden /> Battle
      </>
    ),
  },
  {
    value: "fight",
    title: "Two countries, full screen, no map",
    label: (
      <>
        <Crosshair size={15} aria-hidden /> Fight
      </>
    ),
  },
] as const;

function ModeSwitch() {
  const inBattle = useBattleStore(selectInBattle);
  const inFight = useFightStore(selectInFight);
  const isPainting = useWarStore((s) => s.isPainting);
  return (
    <Segmented
      label="Mode"
      value={inFight ? "fight" : inBattle ? "battle" : "editor"}
      options={MODES}
      onChange={(mode) => {
        if (isPainting) return;
        if (mode !== "fight") leaveFight();
        if (mode !== "battle") leaveBattle();
        if (mode === "battle") enterBattle();
        if (mode === "fight") enterFight();
      }}
      className="mode-switch"
    />
  );
}

/** On a phone the rail at the bottom has no room for these. */
function HistoryButtons() {
  const playing = useWarStore((s) => s.playback.status === "playing");
  const canUndo = useWarStore((s) => s.past.length > 0);
  const canRedo = useWarStore((s) => s.future.length > 0);
  const undo = useWarStore((s) => s.undo);
  const redo = useWarStore((s) => s.redo);
  return (
    <>
      <IconButton label="Undo" disabled={!canUndo || playing} onClick={undo}>
        <Undo2 size={18} aria-hidden />
      </IconButton>
      <IconButton label="Redo" disabled={!canRedo || playing} onClick={redo}>
        <Redo2 size={18} aria-hidden />
      </IconButton>
    </>
  );
}

function ProjectionSwitch({ className }: { className?: string }) {
  const projection = useWarStore((s) => s.settings.projection);
  const setSettings = useWarStore((s) => s.setSettings);
  return (
    <Segmented
      label="Projection"
      value={projection}
      options={PROJECTIONS}
      onChange={(next) => setSettings({ projection: next })}
      className={className}
    />
  );
}

/** Text beside the icon where there is room for it. */
function FileButton({
  label,
  title,
  shortcut,
  Icon,
  onClick,
}: {
  label: string;
  title: string;
  shortcut?: string;
  Icon: LucideIcon;
  onClick(): void;
}) {
  return (
    <Button
      variant="quiet"
      icon={<Icon size={16} aria-hidden />}
      aria-label={title}
      data-tip={shortcut ? `${title} (${shortcut})` : title}
      className="topbar-file"
      onClick={onClick}
    >
      <span className="topbar-file__label">{label}</span>
    </Button>
  );
}

function WideControls() {
  const isAway = useIsAway();
  const inFight = useFightStore(selectInFight);
  const showAtmosphere = useWarStore((s) => s.settings.showAtmosphere);
  const showBorders = useWarStore((s) => s.settings.showBorders);
  const setSettings = useWarStore((s) => s.setSettings);
  const show = useEditorUi((s) => s.show);
  const fullscreen = useFullscreen();
  return (
    <>
      {/* A fight has no map to set up. */}
      {!inFight && (
        <>
          <ProjectionSwitch />
          <div className="ml-1 flex gap-0.5">
            <IconButton
              label="Clouds and vignette"
              aria-pressed={showAtmosphere}
              onClick={() => setSettings({ showAtmosphere: !showAtmosphere })}
            >
              <Cloudy size={16} aria-hidden />
            </IconButton>
            <IconButton
              label="Country borders"
              aria-pressed={showBorders}
              onClick={() => setSettings({ showBorders: !showBorders })}
            >
              <BordersIcon size={16} />
            </IconButton>
          </div>
        </>
      )}
      {!isAway && (
        <>
          <Divider />
          <FileButton
            label="New"
            title="New project"
            Icon={FilePlus}
            onClick={() => show({ type: "new" })}
          />
          <FileButton
            label="Open"
            title="Open project file"
            shortcut={commandShortcut("O")}
            Icon={FolderOpen}
            onClick={pickProjectFile}
          />
          <SaveButton />
        </>
      )}
      {!inFight && <Divider />}
      <IconButton
        label="Keyboard shortcuts"
        shortcut="?"
        onClick={() => show({ type: "shortcuts" })}
      >
        <Keyboard size={16} aria-hidden />
      </IconButton>
      {fullscreen.available && (
        <IconButton
          label={fullscreen.active ? "Leave full screen" : "Full screen"}
          onClick={fullscreen.toggle}
        >
          {fullscreen.active ? (
            <Minimize size={16} aria-hidden />
          ) : (
            <Maximize size={16} aria-hidden />
          )}
        </IconButton>
      )}
    </>
  );
}

function SaveButton() {
  return (
    <FileButton
      label="Save"
      title="Save project file"
      shortcut={commandShortcut("S")}
      Icon={Save}
      onClick={saveProject}
    />
  );
}

function MenuItem({
  Icon,
  children,
  onClick,
}: {
  Icon: LucideIcon;
  children: string;
  onClick(): void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="topbar-menu__item flex items-center gap-2.5 rounded-control px-2 text-left text-[13px] text-chrome-100 transition-colors hover:bg-white/8 active:bg-white/16"
    >
      <Icon size={16} aria-hidden className="text-chrome-400" />
      {children}
    </button>
  );
}

function OverflowMenu({ isPhone }: { isPhone: boolean }) {
  const isAway = useIsAway();
  const inFight = useFightStore(selectInFight);
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLSpanElement>(null);
  const close = useCallback(() => setOpen(false), []);
  const showAtmosphere = useWarStore((s) => s.settings.showAtmosphere);
  const showBorders = useWarStore((s) => s.settings.showBorders);
  const setSettings = useWarStore((s) => s.setSettings);
  const show = useEditorUi((s) => s.show);
  const fullscreen = useFullscreen();

  const run = (action: () => void) => () => {
    close();
    action();
  };

  return (
    <>
      <span ref={anchorRef} className="inline-grid">
        <IconButton
          label="More"
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          className="topbar-more"
        >
          <Ellipsis size={18} aria-hidden />
        </IconButton>
      </span>
      <Popover
        open={open}
        onClose={close}
        anchorRef={anchorRef}
        label="More"
        className="topbar-menu w-64 !p-2"
      >
        {isPhone && !isAway && (
          <div className="border-b border-white/10 px-1 pb-2">
            <ProjectName />
          </div>
        )}
        {!inFight && (
          <div className="grid gap-1 border-b border-white/10 px-2 pt-2 pb-2">
            <ProjectionSwitch className="mb-1.5 w-full" />
            <Switch
              label="Clouds and vignette"
              checked={showAtmosphere}
              onChange={(next) => setSettings({ showAtmosphere: next })}
            />
            <Switch
              label="Country borders"
              checked={showBorders}
              onChange={(next) => setSettings({ showBorders: next })}
            />
            <GraphicsChoice />
          </div>
        )}
        <div className="grid pt-2">
          {!isAway && (
            <>
              {isPhone && (
                <MenuItem Icon={Save} onClick={run(saveProject)}>
                  Save project file
                </MenuItem>
              )}
              <MenuItem Icon={FilePlus} onClick={run(() => show({ type: "new" }))}>
                New project
              </MenuItem>
              <MenuItem Icon={FolderOpen} onClick={run(pickProjectFile)}>
                Open project file
              </MenuItem>
            </>
          )}
          {fullscreen.available && (
            <MenuItem
              Icon={fullscreen.active ? Minimize : Maximize}
              onClick={run(fullscreen.toggle)}
            >
              {fullscreen.active ? "Leave full screen" : "Full screen"}
            </MenuItem>
          )}
          {!isPhone && (
            <MenuItem Icon={Keyboard} onClick={run(() => show({ type: "shortcuts" }))}>
              Keyboard shortcuts
            </MenuItem>
          )}
        </div>
      </Popover>
    </>
  );
}

/** Set when the button was pressed with the keyboard: it is gone during cinema mode. */
let returnFocusToCinema = false;

function CinemaButton() {
  const setCinema = useWarStore((s) => s.setCinema);
  const ref = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (returnFocusToCinema) ref.current?.querySelector("button")?.focus();
    returnFocusToCinema = false;
  }, []);

  return (
    <span ref={ref} className="inline-grid">
      <Button
        variant="accent"
        icon={<Clapperboard size={16} aria-hidden />}
        aria-label="Cinema mode"
        aria-keyshortcuts="H"
        title="Hide every control for recording. Press H or Esc to come back."
        className="topbar-cinema"
        onClick={(e) => {
          returnFocusToCinema = e.detail === 0;
          setCinema(true);
          fillPhoneScreen();
        }}
      >
        <span>
          Cinema<span className="topbar-cinema__rest"> mode</span>
        </span>
        <kbd aria-hidden className="topbar-cinema__key">
          H
        </kbd>
      </Button>
    </span>
  );
}

function DropOverlay() {
  const active = useEditorUi((s) => s.dropActive);
  if (!active) return null;
  return createPortal(
    <div className="project-drop" role="status">
      <p>Drop to open this project</p>
    </div>,
    document.body,
  );
}

export function TopBar() {
  const narrow = useMediaQuery(NARROW_QUERY);
  const isPhone = useMediaQuery(PHONE_QUERY);
  const isAway = useIsAway();
  const isFilmingBattle = useBattleStore((s) => s.phase === "filming");
  const isFilmingFight = useFightStore((s) => s.phase === "filming");
  const isFilming = isFilmingBattle || isFilmingFight;
  return (
    <header className="topbar flex h-11 min-w-0 items-center border-b border-white/10 bg-chrome-900 pr-2 pl-3.5 [grid-area:top]">
      <div className="topbar-brand mr-1.5 flex shrink-0 items-center gap-2">
        <BrandMark size={20} />
        <h1 className="topbar-wordmark">{APP_NAME}</h1>
      </div>
      <ModeSwitch />
      {!isPhone && !isAway && (
        <>
          <Divider />
          <ProjectName />
        </>
      )}
      <div
        className={cx("ml-auto flex shrink-0 items-center pl-2", isFilming && "opacity-40")}
        // These change what the map looks like, and with it the video that is being made.
        inert={isFilming}
      >
        {narrow ? (
          <>
            {!isAway && (isPhone ? <HistoryButtons /> : <SaveButton />)}
            <OverflowMenu isPhone={isPhone} />
          </>
        ) : (
          <WideControls />
        )}
        <span className="w-1.5" aria-hidden />
        <CinemaButton />
      </div>
      <ShortcutsDialog />
      <NewProjectDialog />
      <OpenProjectDialog />
      <DropOverlay />
    </header>
  );
}
