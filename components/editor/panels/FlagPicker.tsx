"use client";

import { Check, Search, Upload } from "lucide-react";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { Button } from "@/components/ui/Button";
import { FlagImage } from "@/components/ui/FlagImage";
import { Popover } from "@/components/ui/Popover";
import { TextField } from "@/components/ui/TextField";
import { countryFlag } from "@/lib/constants";
import { FLAGS, searchFlags, type FlagEntry } from "@/lib/flags";
import { imageFileToDataUrl, isLikelyImageUrl } from "@/lib/imageFile";
import { createId, cx } from "@/lib/utils";
import { useWarStore } from "@/store/warStore";
import type { Flag } from "@/types/war";
import { usePopoverFocus } from "./usePopoverFocus";

/** What a war map reaches for first. Everything else is one search away. */
const COMMON_CODES = [
  "de", "fr", "gb", "ru", "us",
  "it", "jp", "cn", "ua", "pl",
  "tr", "at", "hu", "es", "gr",
  "ro", "bg", "rs", "hr", "cz",
  "se", "no", "fi", "dk", "nl",
  "be", "ch", "pt", "ir", "iq",
  "il", "sy", "in", "pk", "kr",
  "kp", "vn", "eg", "eu", "un",
] as const;

const COMMON: readonly FlagEntry[] = COMMON_CODES.flatMap(
  (code) => FLAGS.find((entry) => entry.code === code) ?? [],
);

const CUSTOM_FLAG_WIDTH = 320;
/** Matches the grid-cols class below. */
const COLUMNS = 5;

function customFlag(src: string, label: string): Flag {
  return { id: createId("flag"), label, code: null, src };
}

/** "Prussia_flag.svg.png" -> "Prussia flag" */
function labelFromFileName(name: string): string {
  const base = name.replace(/(\.[a-z0-9]{2,5})+$/i, "").replace(/[_-]+/g, " ").trim();
  return base.slice(0, 40) || "Custom flag";
}

function labelFromUrl(url: string): string {
  try {
    const last = new URL(url).pathname.split("/").pop() ?? "";
    return labelFromFileName(decodeURIComponent(last));
  } catch {
    return "Custom flag";
  }
}

function imageLoads(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = new Image();
    probe.onload = () => resolve(true);
    probe.onerror = () => resolve(false);
    probe.src = url;
  });
}

/** Arrow keys walk the grid, which is a single Tab stop: 256 of them would be a wall. */
function gridKeys(event: KeyboardEvent<HTMLElement>): void {
  const cells = [...event.currentTarget.querySelectorAll<HTMLElement>("button")];
  const from = cells.findIndex((cell) => cell === document.activeElement);
  const targets: Record<string, number> = {
    ArrowRight: from + 1,
    ArrowLeft: from - 1,
    ArrowDown: from + COLUMNS,
    ArrowUp: from - COLUMNS,
    Home: 0,
    End: cells.length - 1,
  };
  const target = targets[event.key];
  if (from === -1 || target === undefined) return;
  event.preventDefault();
  cells[target]?.focus();
}

interface FlagCellProps {
  flag: Flag;
  picked: boolean;
  /** The one Enter would pick. */
  suggested: boolean;
  tabbable: boolean;
  onPick(flag: Flag): void;
}

function FlagCell({ flag, picked, suggested, tabbable, onPick }: FlagCellProps) {
  return (
    <button
      type="button"
      aria-label={flag.label}
      aria-pressed={picked}
      tabIndex={tabbable ? 0 : -1}
      onClick={() => onPick(flag)}
      className={cx(
        "flag-cell relative grid h-[66px] min-w-0 content-start justify-items-center gap-1 rounded-control px-0.5 pt-2 text-[11px] leading-[13px] transition-colors",
        suggested ? "bg-white/10 text-white" : "text-chrome-300",
        "hover:bg-white/10 hover:text-white active:bg-white/18",
      )}
    >
      {flag.src ? (
        <FlagImage flag={flag} width={80} className="h-6 w-9" />
      ) : (
        // Plain img rather than FlagImage: only this one needs lazy loading.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={`https://flagcdn.com/w80/${flag.code}.png`}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          className="h-6 w-9 bg-chrome-700 object-cover"
        />
      )}
      <span className="line-clamp-2 w-full text-center">{flag.label}</span>
      {picked && (
        <span className="absolute top-1 right-1.5 grid size-4 place-items-center rounded-full bg-white text-chrome-950">
          <Check size={12} strokeWidth={2} aria-hidden />
        </span>
      )}
    </button>
  );
}

interface PickerBodyProps {
  title: string;
  multiple: boolean;
  pickedIds: readonly string[];
  onPick(flag: Flag): void;
}

function PickerBody({ title, multiple, pickedIds, onPick }: PickerBodyProps) {
  const factions = useWarStore((s) => s.factions);
  const allies = useWarStore((s) => s.scene.allies);
  const [query, setQuery] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [url, setUrl] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const errorId = useId();
  const ref = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  usePopoverFocus(ref, "input", true);

  // Historical flags are uploads, and the same one is often needed twice.
  const custom = useMemo(() => {
    const bySrc = new Map<string, Flag>();
    for (const flag of [...factions.map((f) => f.flag), ...Object.values(allies).flat()]) {
      if (flag.src && !bySrc.has(flag.src)) bySrc.set(flag.src, flag);
    }
    return [...bySrc.values()];
  }, [factions, allies]);

  const searching = query.trim() !== "";
  const entries = useMemo(
    () => (searching ? searchFlags(query) : showAll ? FLAGS : COMMON),
    [searching, query, showAll],
  );
  const flags = useMemo(
    () => [
      ...(searching ? [] : custom),
      ...entries.map((entry) => countryFlag(entry.code, entry.name)),
    ],
    [searching, custom, entries],
  );

  /** Runs an image check, then picks it unless the popover was closed meanwhile. */
  const pickCustom = async (prepare: () => Promise<Flag>) => {
    setBusy(true);
    setError(null);
    try {
      const flag = await prepare();
      if (!mounted.current) return;
      setUrl("");
      onPick(flag);
    } catch (reason) {
      if (!mounted.current) return;
      setError(reason instanceof Error ? reason.message : "That image could not be used.");
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  const submitUrl = (event: FormEvent) => {
    event.preventDefault();
    const src = url.trim();
    if (!isLikelyImageUrl(src)) {
      setError("Paste a direct link to an image, starting with https://");
      return;
    }
    void pickCustom(async () => {
      if (!(await imageLoads(src))) {
        throw new Error("That image would not load. Try uploading it instead.");
      }
      return customFlag(src, labelFromUrl(src));
    });
  };

  const upload = (file: File | undefined) => {
    if (!file) return;
    void pickCustom(
      async () =>
        customFlag(await imageFileToDataUrl(file, CUSTOM_FLAG_WIDTH), labelFromFileName(file.name)),
    );
  };

  // When adding several, Enter skips the ones already in, or it would take them out again.
  const suggestion = searching
    ? flags.find((flag) => !multiple || !pickedIds.includes(flag.id))
    : undefined;

  return (
    <div ref={ref} className="flex max-h-[min(500px,calc(100dvh-24px))] flex-col">
      <div className="border-b border-white/10 p-3">
        <h2 className="mb-2 text-[13px] font-semibold">{title}</h2>
        <div className="relative">
          <Search
            size={14}
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-chrome-400"
          />
          <TextField
            label="Search flags"
            hideLabel
            placeholder="Country or code"
            value={query}
            autoComplete="off"
            spellCheck={false}
            className="pl-8"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                gridRef.current?.querySelector("button")?.focus();
              }
              if (e.key !== "Enter" || !suggestion) return;
              e.preventDefault();
              onPick(suggestion);
              setQuery("");
            }}
          />
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-2 [scrollbar-gutter:stable]">
        {flags.length > 0 ? (
          <div
            ref={gridRef}
            role="group"
            aria-label="Flags"
            onKeyDown={gridKeys}
            className="grid grid-cols-5 gap-0.5"
          >
            {flags.map((flag, index) => (
              <FlagCell
                key={flag.id}
                flag={flag}
                picked={pickedIds.includes(flag.id)}
                suggested={flag === suggestion}
                tabbable={index === 0}
                onPick={onPick}
              />
            ))}
          </div>
        ) : (
          <p className="px-1 py-4 text-[13px] text-chrome-300">
            No flag called “{query.trim()}”. Add historical flags as an image below.
          </p>
        )}
        {!searching && !showAll && (
          <Button variant="quiet" className="mt-1 w-full" onClick={() => setShowAll(true)}>
            Show all {FLAGS.length} flags
          </Button>
        )}
      </div>

      <form onSubmit={submitUrl} className="border-t border-white/10 p-3">
        <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] gap-1.5">
          <TextField
            label="Image address"
            hideLabel
            placeholder="Image address"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            value={url}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
            className={error ? "!border-red-400" : undefined}
            onChange={(e) => {
              setUrl(e.target.value);
              setError(null);
            }}
          />
          <Button type="submit" disabled={busy || url.trim() === ""}>
            Use
          </Button>
          <Button
            icon={<Upload size={14} aria-hidden />}
            title="Upload an image"
            disabled={busy}
            onClick={() => fileRef.current?.click()}
          >
            Upload
          </Button>
        </div>
        {error && (
          <p id={errorId} role="alert" className="mt-1.5 text-xs text-red-300">
            {error}
          </p>
        )}
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          aria-label="Upload a flag image"
          tabIndex={-1}
          className="hidden"
          onChange={(e) => {
            upload(e.target.files?.[0]);
            // Lets the same file be chosen again after an error.
            e.target.value = "";
          }}
        />
      </form>
    </div>
  );
}

interface FlagPickerProps {
  open: boolean;
  onClose(): void;
  anchorRef: RefObject<HTMLElement | null>;
  onPick(flag: Flag): void;
  title: string;
  /** Stays open to pick several. Picking a chosen flag again should take it out. */
  multiple?: boolean;
  /** Flags to mark as chosen. */
  pickedIds: readonly string[];
}

/** Searchable country flags plus custom images. Closes itself after a single pick. */
export function FlagPicker({
  open,
  onClose,
  anchorRef,
  onPick,
  title,
  multiple = false,
  pickedIds,
}: FlagPickerProps) {
  return (
    <Popover
      open={open}
      onClose={onClose}
      anchorRef={anchorRef}
      label={title}
      side="left"
      className="flag-picker w-[352px] max-w-[calc(100vw-16px)] overflow-hidden! p-0!"
    >
      <PickerBody
        title={title}
        multiple={multiple}
        pickedIds={pickedIds}
        onPick={(flag) => {
          onPick(flag);
          if (!multiple) onClose();
        }}
      />
    </Popover>
  );
}
