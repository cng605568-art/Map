"use client";

import {
  FilePenLine,
  Flag as FlagIcon,
  LoaderCircle,
  Maximize,
  RotateCcw,
  Swords,
  Undo2,
} from "lucide-react";
import { useState, type CSSProperties } from "react";
import { useStore } from "zustand";
import { fillPhoneScreen } from "@/components/editor/cinemaScreen";
import { Scrubber } from "@/components/timeline/Scrubber";
import { LoopAndSpeed, TransportButtons } from "@/components/timeline/Transport";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { FlagImage } from "@/components/ui/FlagImage";
import type { BattleResult, LogEntry } from "@/lib/battle/types";
import { morphStatus } from "@/lib/playbackEngine";
import { cx, formatCount } from "@/lib/utils";
import { useBattleStore } from "@/store/battleStore";
import { useWarStore } from "@/store/warStore";
import {
  backstageName,
  changeCountries,
  isProjectAtRisk,
  keepBattle,
  saveBackstage,
  startBattle,
  watchBattle,
} from "./battleActions";
import { VideoCard, VideoDownload } from "./BattleVideo";

/** Playback position in steps coarse enough not to render sixty times a second. */
function useProgress(): number {
  return useWarStore((s) => Math.round(s.playback.position * 12) / 12);
}

function landAt(land: readonly number[], position: number): number {
  const from = Math.floor(position);
  const a = land[from] ?? 0;
  const b = land[Math.min(from + 1, land.length - 1)] ?? a;
  return a + (b - a) * (position - from);
}

/** Tug of war: who holds how much of the contested land. */
function LandBar({ result }: { result: BattleResult }) {
  const position = useProgress();
  const sides = result.factions.map((faction, i) => ({
    faction,
    percent: landAt(result.outcome.sides[i]?.land ?? [], position) * 100,
  }));
  return (
    <div className="grid gap-1.5">
      <div className="flex flex-wrap justify-between gap-x-4 gap-y-1">
        {sides.map(({ faction, percent }) => (
          <span
            key={faction.id}
            className={cx(
              "flex min-w-0 items-center gap-1.5 text-[13px]",
              percent < 0.05 && "opacity-45",
            )}
          >
            <FlagImage
              flag={faction.flag}
              fallbackColor={faction.fill}
              width={80}
              className="h-3.5 w-[21px]"
            />
            <span className="truncate font-medium">{faction.name}</span>
            <span className="text-chrome-300 tabular-nums">{Math.round(percent)}%</span>
          </span>
        ))}
      </div>
      <div aria-hidden className="battle-bar battle-bar--slim">
        {sides.map(({ faction, percent }) => (
          <span
            key={faction.id}
            style={
              {
                "--side": faction.border,
                "--side-fill": faction.fill,
                flexGrow: percent,
              } as CSSProperties
            }
          />
        ))}
      </div>
    </div>
  );
}

function LogLine({ entry }: { entry: LogEntry }) {
  return (
    <li className="battle-log__line" data-kind={entry.kind}>
      {entry.flag ? (
        <FlagImage flag={entry.flag} width={80} className="mt-0.5 h-3.5 w-[21px]" />
      ) : (
        <Swords size={14} aria-hidden className="mt-0.5 w-[21px] text-chrome-400" />
      )}
      <span className="min-w-0 flex-1">{entry.text}</span>
      <time className="shrink-0 text-xs text-chrome-400 tabular-nums">{entry.date}</time>
    </li>
  );
}

/** The war so far, newest first. Nothing that has not been shown yet. */
function WarLog({ log }: { log: readonly LogEntry[] }) {
  const position = useProgress();
  const happened = log.filter((entry) => entry.position <= position + 0.05);
  return (
    <ol className="battle-log" aria-label="War log">
      {happened.toReversed().map((entry) => (
        <LogLine key={`${entry.position}-${entry.text}`} entry={entry} />
      ))}
    </ol>
  );
}

export function BattleFighting() {
  const hasResult = useBattleStore((s) => s.result !== null);
  const { ready, total } = useStore(morphStatus);
  return (
    <>
      <div className="battle-body battle-wait" role="status">
        <LoaderCircle size={22} aria-hidden className="animate-spin text-chrome-300" />
        <p className="text-sm font-medium">
          {hasResult ? "Preparing the fronts" : "Fighting the war"}
        </p>
        <p className="text-[13px] text-chrome-400 tabular-nums">
          {hasResult && total > 0
            ? `${Math.min(ready, total)} of ${total} ready`
            : "Big alliances take a few seconds."}
        </p>
      </div>
      <div className="battle-footer">
        <Button className="flex-1" onClick={changeCountries}>
          Cancel
        </Button>
      </div>
    </>
  );
}

function Player() {
  return (
    <div className="battle-player">
      <Scrubber />
      <div className="flex items-center justify-between gap-2">
        <TransportButtons />
        <LoopAndSpeed />
      </div>
    </div>
  );
}

export function BattleWatching({ result }: { result: BattleResult }) {
  return (
    <>
      <div className="battle-body battle-watch">
        <LandBar result={result} />
        <WarLog log={result.log} />
      </div>
      <Player />
    </>
  );
}

/** The project left behind has work that is in no file: ask before letting go of it. */
function KeepDialog({ open, onClose }: { open: boolean; onClose(): void }) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Edit this battle"
      className="!w-[min(460px,calc(100vw-32px))]"
    >
      <p className="text-[13px] leading-relaxed text-pretty text-chrome-300">
        The battle becomes your open project and replaces{" "}
        <span className="break-words text-white">{backstageName()}</span>, which has changes that
        are not saved to a file.
      </p>
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <Button variant="quiet" onClick={onClose}>
          Cancel
        </Button>
        <Button onClick={keepBattle}>Replace it</Button>
        <Button
          variant="accent"
          data-autofocus
          onClick={() => {
            saveBackstage();
            keepBattle();
          }}
        >
          Save it, then edit
        </Button>
      </div>
    </Dialog>
  );
}

function daysInWords(days: number): string {
  if (days < 60) return `${days} days`;
  const months = Math.round(days / 30.44);
  if (months < 24) return `${months} months`;
  const years = Math.round((days / 365.25) * 10) / 10;
  return `${years} years`;
}

export function BattleOver({ result }: { result: BattleResult }) {
  const [asking, setAsking] = useState(false);
  const video = useBattleStore((s) => s.video);
  const winner = result.factions.find((f) => f.id === result.outcome.winnerId);
  if (!winner) return null;
  return (
    <>
      <div className="battle-body">
        <div
          className="battle-winner"
          style={{ "--side": winner.border, "--side-fill": winner.fill } as CSSProperties}
        >
          <FlagImage
            flag={winner.flag}
            fallbackColor={winner.fill}
            className="battle-winner__flag"
          />
          <div className="min-w-0">
            <p className="battle-winner__name">{winner.name} wins</p>
            <p className="text-[13px] text-chrome-300">
              after {daysInWords(result.outcome.days)} of war
            </p>
          </div>
        </div>
        <VideoCard />
        <dl className="grid text-[13px]">
          {result.factions.map((faction, i) => (
            <div
              key={faction.id}
              className="flex items-center gap-2 border-t border-white/8 py-1.5 first:border-0"
            >
              <FlagImage
                flag={faction.flag}
                fallbackColor={faction.fill}
                width={80}
                className="h-3.5 w-[21px]"
              />
              <dt className="min-w-0 flex-1 truncate text-chrome-300">{faction.name}</dt>
              <dd className="tabular-nums">
                {formatCount(result.outcome.sides[i]?.casualties ?? 0)} casualties
              </dd>
            </div>
          ))}
        </dl>
        <div className="grid grid-cols-2 gap-2">
          <Button icon={<RotateCcw size={15} aria-hidden />} onClick={watchBattle}>
            Watch again
          </Button>
          <Button
            icon={<Maximize size={15} aria-hidden />}
            title="Plays it again without any controls"
            onClick={() => {
              useWarStore.getState().setCinema(true);
              fillPhoneScreen();
              watchBattle();
            }}
          >
            Full screen
          </Button>
          <Button icon={<Undo2 size={15} aria-hidden />} onClick={changeCountries}>
            New line-up
          </Button>
          <Button
            icon={<FilePenLine size={15} aria-hidden />}
            title="Opens the battle in the editor, keyframe by keyframe"
            onClick={() => {
              if (isProjectAtRisk()) setAsking(true);
              else keepBattle();
            }}
          >
            Edit it
          </Button>
        </div>
        <WarLog log={result.log} />
      </div>
      <div className="battle-footer">
        <Button
          variant={video ? "solid" : "accent"}
          icon={<FlagIcon size={15} aria-hidden />}
          className={video ? undefined : "flex-1"}
          onClick={() => void startBattle()}
        >
          Rematch
        </Button>
        {video && <VideoDownload video={video} />}
      </div>
      <KeepDialog open={asking} onClose={() => setAsking(false)} />
    </>
  );
}
