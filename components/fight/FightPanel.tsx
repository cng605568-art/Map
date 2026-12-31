"use client";

import { Clapperboard, Dices, Pause, Play, RotateCcw, SkipForward, Swords, X } from "lucide-react";
import { useEffect, type CSSProperties, type ReactNode } from "react";
import "@/components/battle/battle.css";
import { countryName, flagFor } from "@/components/battle/battleActions";
import { CountryField } from "@/components/battle/CountryPicker";
import { Filming, Finished, VideoChoices, VideoDownload } from "@/components/battle/BattleVideo";
import { Button } from "@/components/ui/Button";
import { FlagImage } from "@/components/ui/FlagImage";
import { IconButton } from "@/components/ui/IconButton";
import { Segmented } from "@/components/ui/Segmented";
import { Switch } from "@/components/ui/Switch";
import { boutScenes, ROUND_NAMES, type BoutKind, type Corner } from "@/lib/fights/bout";
import { fightSeconds } from "@/lib/fights/scenes";
import { cx } from "@/lib/utils";
import { canMakeVideos } from "@/lib/video/format";
import { setFightSound, useBattleStore } from "@/store/battleStore";
import { type Bout, CORNERS, useFightStore } from "@/store/fightStore";
import { useMapStore } from "@/store/mapStore";
import "./fight.css";
import {
  cancelFightVideo,
  createFightVideo,
  newFight,
  pickCountry,
  randomPair,
  removeCountry,
  setSlot,
  skipRound,
  startFight,
  togglePause,
  watchAgain,
} from "./fightActions";

const KINDS: readonly { value: BoutKind; label: string; title: string }[] = [
  { value: "all", label: "Full", title: "Soldiers first, then tanks and bombers" },
  { value: "soldiers", label: "Soldiers", title: "Two fights on foot" },
  { value: "tanks", label: "Tanks", title: "Tank against tank" },
  { value: "bombing", label: "Bombing", title: "The bombers come in" },
];

function colorsOf(corner: Corner): CSSProperties {
  const { border, fill } = CORNERS[corner];
  return { "--side": border, "--side-fill": fill } as CSSProperties;
}

/** How long it takes to watch, to the nearest second. */
function lengthOf(kind: BoutKind): number {
  return Math.round(boutScenes(kind).reduce((sum, scene) => sum + fightSeconds(scene), 0));
}

function Slot({ corner }: { corner: Corner }) {
  const isActive = useFightStore((s) => s.slot === corner);
  const id = useFightStore((s) => s.countries[corner]);
  return (
    <div className={cx("duel-slot", isActive && "is-active")} style={colorsOf(corner)}>
      <button
        type="button"
        aria-pressed={isActive}
        className="duel-slot__main"
        onClick={() => setSlot(corner)}
      >
        {id ? (
          <>
            <FlagImage flag={flagFor(id)} className="duel-slot__flag" />
            <span className="duel-slot__name">{countryName(id)}</span>
          </>
        ) : (
          <>
            <span aria-hidden className="duel-slot__flag duel-slot__flag--empty" />
            <span className="duel-slot__name text-chrome-300">
              {corner === 0 ? "First country" : "Second country"}
            </span>
          </>
        )}
      </button>
      {id && (
        <IconButton
          label={`Remove ${countryName(id)}`}
          size="sm"
          className="duel-slot__remove"
          onClick={() => removeCountry(corner)}
        >
          <X size={14} aria-hidden />
        </IconButton>
      )}
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-1.5">
      <span aria-hidden className="text-[13px] text-chrome-300">
        {label}
      </span>
      {children}
    </div>
  );
}

function Setup() {
  const countries = useFightStore((s) => s.countries);
  const kind = useFightStore((s) => s.kind);
  const winner = useFightStore((s) => s.winner);
  const error = useFightStore((s) => s.error);
  const fightSound = useBattleStore((s) => s.fightSound);
  // Names and flags come from the country file.
  const hasCountries = useMapStore((s) => s.countries !== null);
  const [left, right] = countries;

  const winners = [
    { value: "random" as const, label: "Surprise me" },
    ...([0, 1] as const).map((corner) => {
      const id = countries[corner];
      const name = id ? countryName(id) : corner === 0 ? "First" : "Second";
      return {
        value: corner,
        title: `${name} wins`,
        label: id ? (
          <FlagImage flag={{ ...flagFor(id), label: name }} width={80} className="h-4 w-6" />
        ) : (
          name
        ),
      };
    }),
  ];

  return (
    <>
      <div className="battle-body">
        {error && (
          <p role="alert" className="battle-error">
            {error}
          </p>
        )}
        <div className="duel">
          <Slot corner={0} />
          <Slot corner={1} />
          <span aria-hidden className="duel__versus">
            vs
          </span>
        </div>
        <CountryField
          label="Find a country"
          placeholder="Search countries"
          onPick={(id) => {
            pickCountry(id);
            return useFightStore.getState().countries.every(Boolean);
          }}
        />
        <Field label="What to watch">
          <Segmented
            label="What to watch"
            value={kind}
            options={KINDS}
            onChange={(next) => useFightStore.setState({ kind: next })}
            className="w-full"
          />
          <span className="text-xs text-chrome-400">
            {`${KINDS.find((k) => k.value === kind)?.title}. About ${lengthOf(kind)} seconds.`}
          </span>
        </Field>
        <Field label="Who wins">
          <Segmented
            label="Who wins"
            value={winner}
            options={winners}
            onChange={(next) => useFightStore.setState({ winner: next })}
            className="w-full"
          />
        </Field>
        <div className="border-t border-white/10 pt-3">
          <Switch
            label="Sound"
            hint="Gunfire, tanks and bombs. The fights show blood."
            checked={fightSound}
            onChange={setFightSound}
          />
        </div>
      </div>
      <div className="battle-footer">
        <Button
          icon={<Dices size={16} aria-hidden />}
          disabled={!hasCountries}
          title="Draw two countries"
          onClick={randomPair}
        >
          Random
        </Button>
        <Button
          variant="accent"
          icon={<Swords size={16} aria-hidden />}
          disabled={!left || !right || !hasCountries}
          className="flex-1"
          onClick={startFight}
        >
          Start fight
        </Button>
      </div>
    </>
  );
}

function Rounds({ bout }: { bout: Bout }) {
  const round = useFightStore((s) => s.round);
  return (
    <ol className="bout-rounds">
      {bout.cues.map(({ scene }, i) => (
        <li key={scene} aria-current={i === round ? "step" : undefined} data-done={i < round || undefined}>
          <span>{i + 1}</span>
          {ROUND_NAMES[scene]}
        </li>
      ))}
    </ol>
  );
}

function Playing({ bout }: { bout: Bout }) {
  const isPaused = useFightStore((s) => s.isPaused);
  const [first, second] = bout.fighters;
  return (
    <>
      <div className="battle-body">
        <p className="bout-title">{`${first.name} vs ${second.name}`}</p>
        <Rounds bout={bout} />
      </div>
      <div className="battle-footer">
        <Button
          icon={isPaused ? <Play size={15} aria-hidden /> : <Pause size={15} aria-hidden />}
          className="flex-1"
          onClick={togglePause}
        >
          {isPaused ? "Resume" : "Pause"}
        </Button>
        <Button icon={<SkipForward size={15} aria-hidden />} onClick={skipRound}>
          Skip
        </Button>
        <Button icon={<X size={15} aria-hidden />} onClick={newFight}>
          Stop
        </Button>
      </div>
    </>
  );
}

function Video() {
  const video = useFightStore((s) => s.video);
  const error = useFightStore((s) => s.videoError);
  const options = useBattleStore((s) => s.videoOptions);
  if (!canMakeVideos()) return null;
  const isUpToDate =
    video?.options.quality === options.quality && video.options.fps === options.fps;
  return (
    <section aria-label="Video" className="film-card">
      {video && <Finished video={video} label="Video of the fight" />}
      {error && (
        <p role="alert" className="battle-error">
          {error}
        </p>
      )}
      <VideoChoices />
      {!isUpToDate && (
        <Button
          variant={video ? "solid" : "accent"}
          icon={<Clapperboard size={15} aria-hidden />}
          onClick={() => void createFightVideo()}
        >
          {video ? "Create it again" : "Create 16:9 video"}
        </Button>
      )}
    </section>
  );
}

function Result({ bout }: { bout: Bout }) {
  const video = useFightStore((s) => s.video);
  const champion = bout.fighters[bout.winner];
  return (
    <>
      <div className="battle-body">
        <div className="battle-winner" style={colorsOf(bout.winner)}>
          <FlagImage flag={champion.flag} className="battle-winner__flag" />
          <p className="battle-winner__name">{`${champion.name} wins`}</p>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Button icon={<RotateCcw size={15} aria-hidden />} onClick={watchAgain}>
            Watch again
          </Button>
          <Button icon={<Swords size={15} aria-hidden />} onClick={newFight}>
            New fight
          </Button>
        </div>
        <Video />
      </div>
      {video && (
        <div className="battle-footer">
          <VideoDownload video={video} />
        </div>
      )}
    </>
  );
}

/** Where the battle panel stands, for a fight between two countries without a war. */
export function FightPanel() {
  const phase = useFightStore((s) => s.phase);
  const bout = useFightStore((s) => s.bout);
  const progress = useFightStore((s) => s.progress);

  useEffect(() => {
    document.querySelector(".battle-body")?.scrollTo({ top: 0 });
  }, [phase]);

  return (
    <aside aria-label="Fight" className="battle-panel [grid-area:inspector]" data-phase={phase}>
      {phase === "setup" && <Setup />}
      {phase === "playing" && bout && <Playing bout={bout} />}
      {phase === "result" && bout && <Result bout={bout} />}
      {phase === "filming" && <Filming progress={progress} onCancel={cancelFightVideo} />}
    </aside>
  );
}
