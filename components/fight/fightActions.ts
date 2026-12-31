import { countryName, findCountry, flagFor } from "@/components/battle/battleActions";
import { boutCues, boutScenes, type Corner } from "@/lib/fights/bout";
import { BoutPlayer } from "@/lib/fights/boutPlayer";
import { closeSound, wakeSound } from "@/lib/fights/sound";
import { playback } from "@/lib/playbackEngine";
import { VideoError, videoFileName } from "@/lib/video/format";
import { useBattleStore } from "@/store/battleStore";
import { type Bout, CORNERS, useFightStore } from "@/store/fightStore";

/** What "Random" draws from: countries that everybody knows. */
const FAMOUS = (
  "USA CHN RUS IND GBR FRA DEU JPN KOR TUR BRA ITA IRN EGY IDN MYS THA VNM PAK SAU " +
  "AUS CAN MEX ESP POL UKR PHL ARG ZAF NGA SGP NLD SWE NOR GRC"
).split(" ");

let player: BoutPlayer | null = null;
let filming: AbortController | null = null;

export function enterFight(): void {
  if (useFightStore.getState().phase !== "off") return;
  playback.pause();
  const { countries, bout } = useFightStore.getState();
  if (!countries[0] && !countries[1]) {
    // Whoever was picked in Battle is probably wanted here too.
    const { mode, sides } = useBattleStore.getState();
    const [first, second] = sides;
    if (mode === "duel") {
      const left = first?.countryIds[0] ?? null;
      const right = second?.countryIds[0] ?? null;
      useFightStore.setState({ countries: [left, right], slot: left ? 1 : 0 });
    }
  }
  useFightStore.setState({ phase: bout ? "result" : "setup", error: null });
}

export function leaveFight(): void {
  if (useFightStore.getState().phase === "off") return;
  stopPlayer();
  stopFilming();
  closeSound();
  useFightStore.setState({ phase: "off", progress: null });
}

/* ------------------------------------------------------------------ */
/* The line-up                                                         */
/* ------------------------------------------------------------------ */

export function setSlot(slot: Corner): void {
  useFightStore.setState({ slot });
}

export function pickCountry(id: string): void {
  const { countries, slot } = useFightStore.getState();
  const next: [string | null, string | null] = [countries[0], countries[1]];
  const other: Corner = slot === 0 ? 1 : 0;
  // A country cannot fight itself: picked twice, it moves over.
  if (next[other] === id) next[other] = next[slot];
  next[slot] = id;
  useFightStore.setState({ countries: next, slot: next[other] ? slot : other, error: null });
}

export function removeCountry(corner: Corner): void {
  const { countries } = useFightStore.getState();
  const next: [string | null, string | null] = [countries[0], countries[1]];
  next[corner] = null;
  useFightStore.setState({ countries: next, slot: corner });
}

export function randomPair(): void {
  const known = FAMOUS.filter((id) => findCountry(id));
  const draw = () => known.splice(Math.floor(Math.random() * known.length), 1)[0] ?? null;
  useFightStore.setState({ countries: [draw(), draw()], slot: 0, error: null });
}

/* ------------------------------------------------------------------ */
/* The fight                                                           */
/* ------------------------------------------------------------------ */

function stopPlayer(): void {
  player?.dispose();
  player = null;
}

function dropVideo(): void {
  const { video } = useFightStore.getState();
  if (video) URL.revokeObjectURL(video.url);
  useFightStore.setState({ video: null, videoError: null });
}

/** Call from a click: phones only let a page make a sound from inside one. */
function play(bout: Bout): void {
  stopPlayer();
  wakeSound();
  useFightStore.setState({ phase: "playing", bout, round: 0, isPaused: false, error: null });
  player = new BoutPlayer(bout.cues, CORNERS, {
    onRound: (round) => useFightStore.setState({ round }),
    onEnd: () => {
      stopPlayer();
      useFightStore.setState({ phase: "result" });
    },
    onFail: () => {
      stopPlayer();
      useFightStore.setState({
        phase: "setup",
        error: "The fight did not load. Check your connection and try again.",
      });
    },
  });
}

export function startFight(): void {
  const { countries, kind, winner } = useFightStore.getState();
  const [left, right] = countries;
  if (!left || !right) return;
  dropVideo();
  const fighter = (id: string) => ({ id, name: countryName(id), flag: flagFor(id) });
  const fighters = [fighter(left), fighter(right)] as const;
  const won: Corner = winner === "random" ? (Math.random() < 0.5 ? 0 : 1) : winner;
  const cues = boutCues(
    boutScenes(kind),
    [
      { side: 0, flag: fighters[0].flag },
      { side: 1, flag: fighters[1].flag },
    ],
    won,
  );
  play({ kind, fighters, winner: won, cues });
}

export function watchAgain(): void {
  const { bout } = useFightStore.getState();
  if (bout) play(bout);
}

export function togglePause(): void {
  const { phase, isPaused } = useFightStore.getState();
  if (phase !== "playing" || !player) return;
  if (isPaused) {
    wakeSound();
    player.resume();
  } else {
    player.pause();
  }
  useFightStore.setState({ isPaused: !isPaused });
}

export function skipRound(): void {
  player?.skip();
  useFightStore.setState({ isPaused: false });
}

/** Back to the line-up. */
export function newFight(): void {
  stopPlayer();
  dropVideo();
  useFightStore.setState({ phase: "setup", bout: null, error: null });
}

/* ------------------------------------------------------------------ */
/* Video                                                               */
/* ------------------------------------------------------------------ */

function stopFilming(): void {
  filming?.abort();
  filming = null;
}

export async function createFightVideo(): Promise<void> {
  const { bout, phase } = useFightStore.getState();
  if (!bout || phase === "filming") return;
  const { videoOptions, fightSound } = useBattleStore.getState();
  stopPlayer();
  dropVideo();
  const control = new AbortController();
  const { signal } = control;
  filming = control;
  useFightStore.setState({ phase: "filming", progress: { share: 0, secondsLeft: null } });

  let videoError: string | null = null;
  try {
    const [{ choosePlan }, { recordBout }] = await Promise.all([
      import("@/lib/video/encoder"),
      import("@/lib/video/bout"),
    ]);
    const plan = await choosePlan(videoOptions);
    signal.throwIfAborted();
    const { blob, poster, seconds } = await recordBout(bout, plan, fightSound, signal, (progress) =>
      useFightStore.setState({ progress }),
    );
    signal.throwIfAborted();
    const [left, right] = bout.fighters;
    useFightStore.setState({
      video: {
        url: URL.createObjectURL(blob),
        poster,
        fileName: videoFileName(`${left.name} vs ${right.name} fight`),
        bytes: blob.size,
        seconds,
        width: plan.width,
        height: plan.height,
        options: videoOptions,
      },
    });
  } catch (error) {
    // Called off: whoever did so has taken over from here.
    if (signal.aborted) return;
    videoError =
      error instanceof VideoError
        ? error.message
        : "This device stopped writing the video. Try 720p, or close other tabs and apps.";
  }
  filming = null;
  useFightStore.setState({ phase: "result", progress: null, videoError });
}

export function cancelFightVideo(): void {
  stopFilming();
  useFightStore.setState({ phase: "result", progress: null });
}
