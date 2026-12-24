import type { BattleOrder, BattleReply } from "./fight";
import type { BattleResult } from "./types";

/*
 * Opens the worker, so nothing the worker itself uses may import this file: the
 * bundler never gets out of that circle.
 */

interface Pending {
  resolve(result: BattleResult): void;
  reject(error: Error): void;
}

let worker: Worker | null = null;
let isBroken = false;
let lastJob = 0;
const pending = new Map<number, Pending>();

function openWorker(): Worker | null {
  if (worker || isBroken) return worker;
  try {
    worker = new Worker(new URL("../../workers/battle.worker.ts", import.meta.url), {
      type: "module",
    });
  } catch {
    isBroken = true;
    return null;
  }
  worker.addEventListener("message", ({ data }: MessageEvent<BattleReply>) => {
    const job = pending.get(data.job);
    pending.delete(data.job);
    if ("error" in data) job?.reject(new Error(data.error));
    else job?.resolve(data.result);
  });
  worker.addEventListener("error", (event) => {
    event.preventDefault();
    closeBattleWorker(new Error("The battle could not be worked out on this device."));
    isBroken = true;
  });
  return worker;
}

export function closeBattleWorker(reason = new Error("The battle was called off.")): void {
  worker?.terminate();
  worker = null;
  for (const job of pending.values()) job.reject(reason);
  pending.clear();
}

export function requestBattle(order: BattleOrder): Promise<BattleResult> {
  const target = openWorker();
  if (!target) return import("./fight").then(({ fight }) => fight(order));
  lastJob += 1;
  const job = lastJob;
  return new Promise<BattleResult>((resolve, reject) => {
    pending.set(job, { resolve, reject });
    target.postMessage({ job, order });
  });
}
