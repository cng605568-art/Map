import type { MultiPolygon, Polygon, Position } from "geojson";
import { keepFilm } from "@/lib/conquest/films";
import { type EnginePort, type OpenPort, openInlinePort, openWorkerPort } from "@/lib/geo/port";
import type { BasePatch, EngineReply, PackedStates } from "@/lib/geo/protocol";
import {
  type PackedPolygons,
  buffersOf,
  packGeometry,
  packPolygons,
  readPolygons,
  unpackTerritory,
} from "@/lib/geo/transfer";
import type {
  CountryCollection,
  FactionId,
  GeoClient,
  StrokeOptions,
  StrokeSession,
  Territory,
  TerritoryMap,
  TerritoryUpdate,
} from "@/types/war";

type UpdateReply = Extract<EngineReply, { type: "update" }>;
type TransitionReply = Extract<EngineReply, { type: "transition" }>;

export interface GeoClientDeps {
  openWorker: OpenPort;
  openInline: OpenPort;
  requestFrame(callback: () => void): void;
}

const browserDeps: GeoClientDeps = {
  openWorker: openWorkerPort,
  openInline: openInlinePort,
  requestFrame: (callback) => {
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(callback);
    else setTimeout(callback, 16);
  },
};

/** Geometry the engine produced. It can go back in without being checked again. */
const engineMade = new WeakSet<MultiPolygon>();

/** Longest stretch the main thread spends decoding in-between states before letting go. */
const DECODE_SLICE_MS = 6;

function shutDown(): Error {
  return new Error("The geometry engine was shut down.");
}

/* ------------------------------------------------------------------ */
/* Jobs                                                                */
/* ------------------------------------------------------------------ */

/** Strokes and claims run strictly one after another: each builds on the last one's land. */
interface Job {
  readonly id: number;
  /** Land that differed from the engine's when the job was requested. All else is followed. */
  readonly detached: Map<FactionId, Territory>;
  start(port: EnginePort, base: BasePatch[]): void;
  /** Returns true once the job is complete. */
  receive(reply: UpdateReply | null, message: string): boolean;
  /** Ends the job early without leaving its caller waiting. */
  abandon(reason: Error): void;
}

class StrokeJob implements Job, StrokeSession {
  private pending: number[] = [];
  private inFlight: { points: number[]; last: boolean } | null = null;
  private port: EnginePort | null = null;
  private ended = false;
  private readonly finished: Promise<void>;
  private finish: () => void = () => undefined;

  constructor(
    readonly id: number,
    readonly detached: Map<FactionId, Territory>,
    private readonly options: StrokeOptions,
    private readonly frames: FrameGate,
    private readonly deliver: (reply: UpdateReply) => void,
  ) {
    this.finished = new Promise((resolve) => {
      this.finish = resolve;
    });
  }

  extend(points: Position[]): void {
    if (this.ended) return;
    for (const [lng, lat] of points) {
      if (lng !== undefined && lat !== undefined) this.pending.push(lng, lat);
    }
    this.pump();
  }

  end(): Promise<void> {
    this.ended = true;
    this.pump();
    return this.finished;
  }

  start(port: EnginePort, base: BasePatch[]): void {
    this.port = port;
    if (this.inFlight) {
      // Taking over from an engine that died: whatever it had not answered is painted again.
      this.pending = this.inFlight.points.concat(this.pending);
      this.inFlight = null;
    }
    const transfer = base.flatMap(({ land }) => (land ? buffersOf(land) : []));
    port.post({ type: "begin", job: this.id, base, options: this.options }, transfer);
    this.pump();
  }

  receive(reply: UpdateReply | null): boolean {
    const last = this.inFlight?.last ?? false;
    this.inFlight = null;
    if (reply) this.deliver(reply);
    if (last) this.abandon();
    else this.pump();
    return last;
  }

  abandon(): void {
    this.ended = true;
    this.port = null;
    this.finish();
  }

  /** At most one tick under way and at most one per frame; the final one never waits. */
  private pump(): void {
    if (!this.port || this.inFlight) return;
    if (!this.ended) {
      if (this.pending.length === 0) return;
      if (!this.frames.tryEnter(() => this.pump())) return;
    }
    const points = this.pending;
    this.pending = [];
    this.inFlight = { points, last: this.ended };
    const buffer = Float64Array.from(points);
    this.port.post(
      { type: "paint", job: this.id, points: buffer, last: this.ended },
      [buffer.buffer],
    );
  }
}

class ClaimJob implements Job {
  constructor(
    readonly id: number,
    readonly detached: Map<FactionId, Territory>,
    private readonly factionId: FactionId | null,
    private readonly area: Polygon | MultiPolygon,
    private readonly deliver: (reply: UpdateReply) => void,
    private readonly reject: (reason: Error) => void,
  ) {}

  start(port: EnginePort, base: BasePatch[]): void {
    const area = packGeometry(this.area);
    const transfer = base.flatMap(({ land }) => (land ? buffersOf(land) : []));
    port.post(
      { type: "assign", job: this.id, base, factionId: this.factionId, area },
      [...transfer, ...buffersOf(area)],
    );
  }

  receive(reply: UpdateReply | null, message: string): boolean {
    if (reply) this.deliver(reply);
    else this.reject(new Error(message));
    return true;
  }

  abandon(reason: Error): void {
    this.reject(reason);
  }
}

/** Lets one paint tick through per animation frame. */
class FrameGate {
  private open = true;
  private waiting: (() => void) | null = null;

  constructor(private readonly requestFrame: (callback: () => void) => void) {}

  /** Enters now if this frame is still free; otherwise calls `retry` on the next one. */
  tryEnter(retry: () => void): boolean {
    if (!this.open) {
      this.waiting = retry;
      return false;
    }
    this.open = false;
    this.waiting = null;
    this.requestFrame(() => {
      this.open = true;
      const next = this.waiting;
      this.waiting = null;
      next?.();
    });
    return true;
  }
}

interface Transition {
  from: TerritoryMap;
  to: TerritoryMap;
  steps: number;
  resolve: (states: TerritoryMap[]) => void;
  reject: (reason: Error) => void;
}

/* ------------------------------------------------------------------ */
/* Client                                                              */
/* ------------------------------------------------------------------ */

class EngineClient implements GeoClient {
  private readonly frames: FrameGate;
  private paintPort: EnginePort | null = null;
  private morphPort: EnginePort | null = null;
  private workerFailed = false;
  private disposed = false;
  private nextId = 1;

  /** The land the paint engine holds, as the very objects handed to the caller. */
  private readonly synced = new Map<FactionId, MultiPolygon>();
  private active: Job | null = null;
  private readonly queue: Job[] = [];
  private readonly transitions = new Map<number, Transition>();

  constructor(
    private readonly deps: GeoClientDeps,
    private land: CountryCollection | null,
    private readonly onLand: (land: CountryCollection) => void,
    private readonly onDispose: () => void,
  ) {
    this.frames = new FrameGate(deps.requestFrame);
  }

  setLand(countries: CountryCollection): void {
    if (this.disposed) return;
    const isNew = countries !== this.land;
    this.land = countries;
    this.onLand(countries);
    if (!this.paintPort) this.openPaintPort();
    else if (isNew) this.postLand(this.paintPort);
  }

  beginStroke(
    territories: TerritoryMap,
    options: StrokeOptions,
    onUpdate: (update: TerritoryUpdate) => void,
  ): StrokeSession {
    const job = new StrokeJob(
      this.takeId(),
      this.detachedFrom(territories),
      options,
      this.frames,
      (reply) => {
        const update = this.adopt(reply);
        if (
          Object.keys(update.changed).length > 0 ||
          update.gainedKm2 > 0 ||
          Object.keys(update.lostKm2).length > 0
        ) {
          notify(() => onUpdate(update));
        }
      },
    );
    this.enqueue(job);
    return job;
  }

  assignArea(
    territories: TerritoryMap,
    factionId: FactionId | null,
    area: Polygon | MultiPolygon,
  ): Promise<TerritoryUpdate> {
    return new Promise((resolve, reject) => {
      this.enqueue(
        new ClaimJob(
          this.takeId(),
          this.detachedFrom(territories),
          factionId,
          area,
          (reply) => resolve(this.adopt(reply)),
          reject,
        ),
      );
    });
  }

  computeTransition(from: TerritoryMap, to: TerritoryMap, steps: number): Promise<TerritoryMap[]> {
    if (this.disposed) return Promise.reject(shutDown());
    if (!(steps >= 1)) return Promise.resolve([]);
    return new Promise((resolve, reject) => {
      const id = this.takeId();
      const transition: Transition = { from, to, steps: Math.floor(steps), resolve, reject };
      this.transitions.set(id, transition);
      if (this.morphPort) postTransition(this.morphPort, id, transition);
      else this.openMorphPort();
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.paintPort?.close();
    this.morphPort?.close();
    this.paintPort = null;
    this.morphPort = null;
    this.abandonAll(shutDown());
    this.failTransitions(shutDown());
    this.onDispose();
  }

  private takeId(): number {
    const id = this.nextId;
    this.nextId += 1;
    return id;
  }

  /* ------------------------------ queue ------------------------------ */

  /**
   * Land the caller sees differently from the engine, after an undo for example. Comparing now
   * rather than when the job starts matters: a job still running may add to land the caller
   * passed in good faith, and that must not be rolled back.
   */
  private detachedFrom(territories: TerritoryMap): Map<FactionId, Territory> {
    const detached = new Map<FactionId, Territory>();
    for (const id of new Set([...Object.keys(territories), ...this.synced.keys()])) {
      const given = territories[id] ?? null;
      if (given !== (this.synced.get(id) ?? null)) detached.set(id, given);
    }
    return detached;
  }

  private enqueue(job: Job): void {
    if (this.disposed) {
      job.abandon(shutDown());
      return;
    }
    this.queue.push(job);
    this.startNext();
  }

  private startNext(): void {
    if (this.active || this.disposed) return;
    const job = this.queue.shift();
    if (!job) return;
    this.active = job;
    try {
      const port = this.paintPort ?? this.openPaintPort();
      const base: BasePatch[] = [];
      for (const [id, land] of job.detached) {
        if (land === (this.synced.get(id) ?? null)) continue;
        base.push(patchFor(id, land));
        if (land) this.synced.set(id, land);
        else this.synced.delete(id);
      }
      job.start(port, base);
    } catch (error) {
      // Unreadable input must not block the jobs behind it.
      this.active = null;
      this.synced.clear();
      job.abandon(error instanceof Error ? error : new Error("Unreadable territory."));
      this.startNext();
    }
  }

  private adopt(reply: UpdateReply): TerritoryUpdate {
    const changed: TerritoryMap = {};
    for (const { id, land } of reply.changed) {
      const territory = land && unpackTerritory(land);
      changed[id] = territory;
      if (territory) {
        engineMade.add(territory);
        this.synced.set(id, territory);
      } else {
        this.synced.delete(id);
      }
    }
    return { changed, gainedKm2: reply.gainedKm2, lostKm2: reply.lostKm2 };
  }

  private abandonAll(reason: Error): void {
    const jobs = this.active ? [this.active, ...this.queue] : [...this.queue];
    this.active = null;
    this.queue.length = 0;
    this.synced.clear();
    for (const job of jobs) job.abandon(reason);
  }

  /* ------------------------------ ports ------------------------------ */

  /** Prefers a worker and settles for this thread. */
  private open(events: Parameters<OpenPort>[0]): EnginePort {
    if (!this.workerFailed) {
      try {
        return this.deps.openWorker(events);
      } catch {
        this.workerFailed = true;
      }
    }
    return this.deps.openInline(events);
  }

  private openPaintPort(): EnginePort {
    const port = this.open({
      onReply: (reply) => this.receive(port, reply),
      onLost: (reason) => this.losePaintPort(port, reason),
    });
    this.paintPort = port;
    this.postLand(port);
    return port;
  }

  private postLand(port: EnginePort): void {
    if (!this.land) return;
    const land = packPolygons(this.land.features.flatMap((f) => readPolygons(f.geometry)));
    port.post({ type: "land", land }, buffersOf(land));
  }

  private receive(port: EnginePort, reply: EngineReply): void {
    const job = this.active;
    if (port !== this.paintPort || !job || reply.job !== job.id) return;
    if (reply.type === "transition") return;
    const done =
      reply.type === "update" ? job.receive(reply, "") : job.receive(null, reply.message);
    // A callback may have disposed of this client or started the next job already.
    if (done && this.active === job) {
      this.active = null;
      this.startNext();
    }
  }

  /** Carries on without the engine that died, from the land it last reported. */
  private losePaintPort(lost: EnginePort, reason: Error): void {
    if (this.paintPort !== lost) return;
    this.paintPort = null;
    if (!lost.remote) {
      this.abandonAll(reason);
      return;
    }
    this.workerFailed = true;
    if (!this.active) {
      this.synced.clear();
      return;
    }
    const port = this.openPaintPort();
    this.active.start(
      port,
      [...this.synced].map(([id, land]) => patchFor(id, land)),
    );
  }

  /* --------------------------- transitions --------------------------- */

  private openMorphPort(): void {
    const port = this.open({
      onReply: (reply) => {
        if (port === this.morphPort) this.receiveTransition(reply);
      },
      onLost: (reason) => {
        if (port !== this.morphPort) return;
        this.morphPort = null;
        if (port.remote) {
          this.workerFailed = true;
          if (this.transitions.size > 0) this.openMorphPort();
        } else this.failTransitions(reason);
      },
    });
    this.morphPort = port;
    for (const [id, transition] of this.transitions) postTransition(port, id, transition);
  }

  private receiveTransition(reply: EngineReply): void {
    const transition = this.transitions.get(reply.job);
    if (!transition || reply.type === "update") return;
    this.transitions.delete(reply.job);
    if (reply.type === "failed") {
      transition.reject(new Error(reply.message));
      return;
    }
    decodeStates(reply, transition).then(
      (states) => {
        if (this.disposed) {
          transition.reject(shutDown());
          return;
        }
        if (reply.film) keepFilm(states, reply.film);
        transition.resolve(states);
      },
      transition.reject,
    );
  }

  private failTransitions(reason: Error): void {
    const waiting = [...this.transitions.values()];
    this.transitions.clear();
    for (const { reject } of waiting) reject(reason);
  }
}

function patchFor(id: FactionId, land: Territory): BasePatch {
  return { id, land: land && packGeometry(land), trusted: land !== null && engineMade.has(land) };
}

/** A caller's mistake must surface as an error, not stall the queue. */
function notify(callback: () => void): void {
  try {
    callback();
  } catch (error) {
    setTimeout(() => {
      throw error;
    }, 0);
  }
}

function postTransition(port: EnginePort, job: number, { from, to, steps }: Transition): void {
  const shapes: PackedPolygons[] = [];
  const known = new Map<MultiPolygon, number>();
  const pack = (state: TerritoryMap) => {
    const out: Record<FactionId, number | null> = {};
    for (const [id, territory] of Object.entries(state)) {
      if (!territory) {
        out[id] = null;
        continue;
      }
      let index = known.get(territory);
      if (index === undefined) {
        index = shapes.push(packGeometry(territory)) - 1;
        known.set(territory, index);
      }
      out[id] = index;
    }
    return out;
  };
  const ends: PackedStates = { shapes, states: [pack(from), pack(to)] };
  port.post({ type: "transition", job, ends, steps }, shapes.flatMap(buffersOf));
}

/**
 * Rebuilds in-between states, giving factions that stand still the caller's own objects.
 * A long transition holds hundreds of thousands of vertices, hence the pauses.
 */
async function decodeStates(
  reply: TransitionReply,
  { from, to }: Transition,
): Promise<TerritoryMap[]> {
  const shapes: Territory[] = [];
  let sliceStart = performance.now();
  for (const packed of reply.shapes) {
    if (performance.now() - sliceStart > DECODE_SLICE_MS) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      sliceStart = performance.now();
    }
    shapes.push(unpackTerritory(packed));
  }
  return reply.states.map((state) => {
    const out: TerritoryMap = {};
    for (const [id, source] of Object.entries(state)) {
      if (source === "from") out[id] = from[id] ?? null;
      else if (source === "to") out[id] = to[id] ?? null;
      else out[id] = source === null ? null : (shapes[source] ?? null);
    }
    return out;
  });
}

/* ------------------------------------------------------------------ */
/* Singleton                                                           */
/* ------------------------------------------------------------------ */

/** Outlives a disposed client, so its successor can paint on land without being told again. */
let knownLand: CountryCollection | null = null;
let current: GeoClient | null = null;

export function createGeoClient(
  deps: Partial<GeoClientDeps> = {},
  land: CountryCollection | null = null,
  onLand: (land: CountryCollection) => void = () => undefined,
  onDispose: () => void = () => undefined,
): GeoClient {
  return new EngineClient({ ...browserDeps, ...deps }, land, onLand, onDispose);
}

/** The shared client. Created on first use, and again after `dispose()`. */
export function getGeoClient(): GeoClient {
  current ??= createGeoClient(
    {},
    knownLand,
    (land) => {
      knownLand = land;
    },
    () => {
      current = null;
    },
  );
  return current;
}
