import { normalizeProject } from "@/lib/projectIO";
import { useWarStore, type WarStore } from "@/store/warStore";

/*
 * Keeps the current project in IndexedDB. The project is stored as an object
 * graph rather than text: structured clone keeps shared geometry shared, and is
 * much cheaper than serialising every keyframe on each save.
 *
 * Autosave is a safety net, so nothing here ever throws. Where storage is
 * unavailable (private windows, blocked cookies) it simply does nothing.
 */

const DB_NAME = "frontline-studio";
const STORE_NAME = "projects";
const KEY = "current";
/** A save that could not be read, set aside before the next one replaces it. */
const UNREADABLE_KEY = "unreadable";
const SAVE_DELAY_MS = 1500;

const LOCK_NAME = "frontline-studio-autosave";
/** A page that is just reloading takes a moment to let go of the lock. */
const LOCK_PATIENCE_MS = 3000;

/** Bumped by `clearAutosave` so that a save already on its way is dropped. */
let generation = 0;
let stopSaving: (() => void) | null = null;
let warnedAboutSpace = false;
let warnedAboutTabs = false;
/** Set while something is on stage that must not replace the saved project. */
let onHold = false;
let saveNow: (() => void) | null = null;

/**
 * Kept open between saves. A closing page only gets to finish what it has already
 * asked the database for, so the last save cannot wait for a connection first.
 */
let connection: IDBDatabase | null = null;

function openDatabase(): Promise<IDBDatabase> {
  if (connection) return Promise.resolve(connection);
  return new Promise((resolve, reject) => {
    // Reading `indexedDB` itself throws in some sandboxed frames.
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE_NAME);
    request.onsuccess = () => {
      const database = request.result;
      const release = () => {
        if (connection === database) connection = null;
      };
      database.onclose = release;
      // Another tab is upgrading or deleting the database: do not stand in its way.
      database.onversionchange = () => {
        release();
        database.close();
      };
      connection = database;
      resolve(database);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("The autosave database is busy."));
  });
}

function transact<T>(
  database: IDBDatabase,
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, mode);
    const request = run(transaction.objectStore(STORE_NAME));
    transaction.oncomplete = () => resolve(request.result);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
    if (mode === "readwrite") transaction.commit();
  });
}

/** Starts within the same tick when the database is already open. */
function withStore<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const current = connection;
  if (current) {
    try {
      return transact(current, mode, run);
    } catch {
      // Closed behind our back: open a fresh one below.
      connection = null;
      current.close();
    }
  }
  return openDatabase().then((database) => transact(database, mode, run));
}

async function save(): Promise<void> {
  const startedIn = generation;
  const project = useWarStore.getState().exportProject();
  try {
    await withStore("readwrite", (store) => store.put(project, KEY));
    if (startedIn !== generation) await withStore("readwrite", (store) => store.delete(KEY));
  } catch (error) {
    const isFull = error instanceof DOMException && error.name === "QuotaExceededError";
    if (!isFull || warnedAboutSpace) return;
    warnedAboutSpace = true;
    useWarStore
      .getState()
      .toast("error", "Browser storage is full, so autosave has stopped. Save the project to a file to keep it.");
  }
}

/**
 * There is one autosave, so only one tab may write it: two would keep replacing
 * each other's project. Calls back with whether this tab is the one, and returns
 * a function that lets the next tab in.
 */
function claimAutosave(onAnswer: (isOurs: boolean) => void): () => void {
  // Missing on plain http, where autosaving from every tab beats not saving at all.
  if (!navigator.locks) {
    onAnswer(true);
    return () => {};
  }
  let release = () => {};
  let released = false;
  const patience = new AbortController();
  const timer = setTimeout(() => patience.abort(), LOCK_PATIENCE_MS);
  navigator.locks
    .request(LOCK_NAME, { signal: patience.signal }, () => {
      clearTimeout(timer);
      if (released) return undefined;
      onAnswer(true);
      return new Promise<void>((resolve) => {
        release = resolve;
      });
    })
    .catch(() => {
      if (!released) onAnswer(false);
    });
  return () => {
    released = true;
    clearTimeout(timer);
    patience.abort();
    release();
  };
}

function projectChanged(a: WarStore, b: WarStore): boolean {
  return (
    a.scene !== b.scene ||
    a.keyframes !== b.keyframes ||
    a.factions !== b.factions ||
    a.settings !== b.settings ||
    a.camera !== b.camera ||
    a.projectName !== b.projectName
  );
}

/** Saves shortly after each change, but never mid-stroke or during playback. */
export function startAutosave(): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let dirty = false;
  let isOurs = false;

  const isBusy = () => {
    const { isPainting, playback } = useWarStore.getState();
    return isPainting || playback.status === "playing";
  };
  const cancel = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  /** Playback only shows what was already there, so at a pinch any frame of it will do. */
  const flushNow = () => {
    if (onHold || !dirty || !isOurs || useWarStore.getState().isPainting) return;
    cancel();
    dirty = false;
    void save();
  };
  const flush = () => {
    if (!isBusy()) flushNow();
  };
  const schedule = () => {
    cancel();
    timer = setTimeout(flush, SAVE_DELAY_MS);
  };

  const letGo = claimAutosave((answer) => {
    isOurs = answer;
    if (isOurs) {
      if (dirty && !isBusy()) schedule();
      return;
    }
    if (warnedAboutTabs) return;
    warnedAboutTabs = true;
    useWarStore
      .getState()
      .toast(
        "info",
        "Frontline Studio is open in another tab, which has autosave. Save this project to a file to keep it.",
      );
  });

  const unsubscribe = useWarStore.subscribe((state, previous) => {
    if (onHold) return;
    const wasPlaying = previous.playback.status === "playing";
    // Playback writes a scene per frame and holds saves back: whatever is waiting goes first.
    if (!wasPlaying && state.playback.status === "playing") flushNow();
    const busy = isBusy();
    if (projectChanged(state, previous)) {
      dirty = true;
      if (!busy) schedule();
      return;
    }
    // The stroke or playback that held a save back has just ended.
    if (dirty && (previous.isPainting || wasPlaying) && !busy) schedule();
  });
  const onHidden = () => {
    if (document.visibilityState === "hidden") flushNow();
  };
  document.addEventListener("visibilitychange", onHidden);
  window.addEventListener("pagehide", flushNow);
  const discard = () => {
    cancel();
    dirty = false;
  };
  stopSaving = discard;
  saveNow = flushNow;

  return () => {
    unsubscribe();
    document.removeEventListener("visibilitychange", onHidden);
    window.removeEventListener("pagehide", flushNow);
    flush();
    cancel();
    letGo();
    if (stopSaving === discard) stopSaving = null;
    if (saveNow === flushNow) saveNow = null;
  };
}

/**
 * Battles play out in the same store as the project. While one does, the project is
 * saved as it was and left alone. Put it back before releasing the hold.
 */
export function holdAutosave(): void {
  if (onHold) return;
  saveNow?.();
  onHold = true;
}

export function releaseAutosave(): void {
  onHold = false;
}

/**
 * Loads the last autosaved project. Resolves false when there is none to load.
 * `isWanted` is asked right before it goes on stage: a quick visitor may have
 * started working while the database was opening, and that work stays.
 */
export async function restoreAutosave(isWanted: () => boolean = () => true): Promise<boolean> {
  let stored: unknown;
  try {
    stored = await withStore<unknown>("readonly", (store) => store.get(KEY));
  } catch {
    return false;
  }
  if (stored === undefined) return false;
  try {
    const project = normalizeProject(stored);
    if (!isWanted()) return true;
    useWarStore.getState().loadProject(project);
    return true;
  } catch {
    // Damaged, or written by a newer version: the next save must not be what destroys it.
    await withStore("readwrite", (store) => store.put(stored, UNREADABLE_KEY)).catch(() => {});
    useWarStore
      .getState()
      .toast("error", "Your last project could not be opened. This browser keeps a copy of it.");
    return false;
  }
}

export async function clearAutosave(): Promise<void> {
  generation += 1;
  stopSaving?.();
  try {
    await withStore("readwrite", (store) => store.delete(KEY));
  } catch {
    // Nothing stored, or nowhere to store it: already clear.
  }
}
