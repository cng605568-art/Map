import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectFile } from "@/types/war";

/** Just enough of IndexedDB for one store: requests answer in order, a tick later. */
function fakeIndexedDb(records: Map<string, unknown>) {
  const answer = <T>(result: T) => {
    const request = { result, onsuccess: null as (() => void) | null };
    queueMicrotask(() => request.onsuccess?.());
    return request;
  };
  const transaction = () => {
    const it = {
      oncomplete: null as (() => void) | null,
      commit: () => {},
      objectStore: () => ({
        put: (value: unknown, key: string) => answer(records.set(key, structuredClone(value))),
        get: (key: string) => answer(structuredClone(records.get(key))),
        delete: (key: string) => answer(records.delete(key)),
      }),
    };
    queueMicrotask(() => it.oncomplete?.());
    return it;
  };
  return { open: () => answer({ transaction, close: () => {} }) };
}

/** A lock manager shared by "tabs", each of which is a fresh copy of the module. */
function fakeLocks() {
  const queue: (() => void)[] = [];
  let held = false;
  const next = () => {
    held = false;
    queue.shift()?.();
  };
  return {
    request: (_name: string, { signal }: { signal: AbortSignal }, run: () => unknown) =>
      new Promise<void>((resolve, reject) => {
        const start = () => {
          held = true;
          void Promise.resolve(run()).then(() => {
            resolve();
            next();
          });
        };
        if (!held) {
          start();
          return;
        }
        queue.push(start);
        signal.addEventListener("abort", () => {
          const at = queue.indexOf(start);
          if (at === -1) return;
          queue.splice(at, 1);
          reject(new DOMException("Aborted", "AbortError"));
        });
      }),
  };
}

const records = new Map<string, unknown>();
let page: EventTarget & { visibilityState: string };
let stops: (() => void)[] = [];

const saved = () => records.get("current") as ProjectFile | undefined;
const settle = () => vi.advanceTimersByTimeAsync(0);

/** Loads the app's modules afresh, as another tab would. */
async function openTab() {
  vi.resetModules();
  const { useWarStore } = await import("@/store/warStore");
  const autosave = await import("@/lib/autosave");
  const start = () => {
    const stop = autosave.startAutosave();
    stops.push(stop);
    return stop;
  };
  return { ...autosave, start, state: useWarStore.getState };
}

beforeEach(() => {
  vi.useFakeTimers();
  records.clear();
  stops = [];
  page = Object.assign(new EventTarget(), { visibilityState: "visible" });
  vi.stubGlobal("indexedDB", fakeIndexedDb(records));
  vi.stubGlobal("document", page);
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("navigator", { locks: fakeLocks() });
});

afterEach(() => {
  for (const stop of stops) stop();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("saving", () => {
  it("saves shortly after a change, and restores it", async () => {
    const tab = await openTab();
    tab.start();
    tab.state().setProjectName("Winter");
    await vi.advanceTimersByTimeAsync(1000);
    expect(saved()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1000);
    expect(saved()?.name).toBe("Winter");

    const reloaded = await openTab();
    await expect(reloaded.restoreAutosave()).resolves.toBe(true);
    expect(reloaded.state().projectName).toBe("Winter");
  });

  it("saves waiting changes the moment playback starts", async () => {
    const tab = await openTab();
    tab.start();
    await settle();
    tab.state().captureKeyframe();
    tab.state().setPlayback({ status: "playing" });
    await settle();
    expect(saved()?.keyframes).toHaveLength(1);
  });

  it("does not save a frame of playback until the page goes away", async () => {
    const tab = await openTab();
    tab.start();
    await settle();
    tab.state().setPlayback({ status: "playing" });
    tab.state().showScene({ ...tab.state().scene, date: "In between" });
    await vi.advanceTimersByTimeAsync(5000);
    expect(saved()).toBeUndefined();
    page.visibilityState = "hidden";
    page.dispatchEvent(new Event("visibilitychange"));
    await settle();
    expect(saved()?.scene.date).toBe("In between");
  });

  it("never saves half a stroke", async () => {
    const tab = await openTab();
    tab.start();
    await settle();
    tab.state().beginStroke();
    tab.state().setDate("Mid-stroke");
    page.visibilityState = "hidden";
    page.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(5000);
    expect(saved()).toBeUndefined();
    tab.state().endStroke();
    await vi.advanceTimersByTimeAsync(2000);
    expect(saved()?.scene.date).toBe("Mid-stroke");
  });

  it("forgets everything on request, including what was about to be saved", async () => {
    const tab = await openTab();
    tab.start();
    await settle();
    tab.state().setProjectName("Broken");
    await tab.clearAutosave();
    await vi.advanceTimersByTimeAsync(5000);
    expect(records.size).toBe(0);
  });
});

describe("two tabs", () => {
  it("lets only the first one save, and tells the second once", async () => {
    const first = await openTab();
    first.start();
    await settle();
    const second = await openTab();
    second.start();
    second.state().setProjectName("Second");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(saved()).toBeUndefined();
    const notes = second.state().toasts.filter((t) => t.message.includes("another tab"));
    expect(notes).toHaveLength(1);
    second.start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(second.state().toasts.filter((t) => t.message.includes("another tab"))).toHaveLength(1);

    first.state().setProjectName("First");
    await vi.advanceTimersByTimeAsync(2000);
    expect(saved()?.name).toBe("First");
    expect(first.state().toasts).toEqual([]);
  });

  it("waits for a reloading page to let go, and saves what changed meanwhile", async () => {
    const before = await openTab();
    const stop = before.start();
    await settle();
    const after = await openTab();
    after.start();
    after.state().setProjectName("After the reload");
    await vi.advanceTimersByTimeAsync(1000);
    stop();
    await vi.advanceTimersByTimeAsync(3000);
    expect(saved()?.name).toBe("After the reload");
    expect(after.state().toasts).toEqual([]);
  });

  it("saves from every tab where the browser has no locks", async () => {
    vi.stubGlobal("navigator", {});
    const tab = await openTab();
    tab.start();
    tab.state().setProjectName("Plain http");
    await vi.advanceTimersByTimeAsync(2000);
    expect(saved()?.name).toBe("Plain http");
  });
});

describe("restoring", () => {
  it("does nothing when there is no save", async () => {
    const tab = await openTab();
    await expect(tab.restoreAutosave()).resolves.toBe(false);
    expect(tab.state().toasts).toEqual([]);
  });

  it("leaves work alone that began before the save was read", async () => {
    const earlier = await openTab();
    earlier.state().setProjectName("Yesterday");
    records.set("current", earlier.state().exportProject());
    const tab = await openTab();
    const restoring = tab.restoreAutosave(() => tab.state().projectName === "Untitled war");
    tab.state().setProjectName("Just started");
    await expect(restoring).resolves.toBe(true);
    expect(tab.state().projectName).toBe("Just started");
    await expect(tab.restoreAutosave(() => true)).resolves.toBe(true);
    expect(tab.state().projectName).toBe("Yesterday");
  });

  it("sets an unreadable save aside before anything can replace it", async () => {
    const newer = { format: "frontline-studio", version: 99, name: "From the future" };
    records.set("current", newer);
    const tab = await openTab();
    await expect(tab.restoreAutosave()).resolves.toBe(false);
    expect(records.get("unreadable")).toEqual(newer);
    expect(tab.state().toasts.at(-1)?.tone).toBe("error");
    tab.start();
    tab.state().setProjectName("Demo");
    await vi.advanceTimersByTimeAsync(2000);
    expect(saved()?.name).toBe("Demo");
    expect(records.get("unreadable")).toEqual(newer);
  });
});
