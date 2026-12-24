/**
 * Strokes and claims rewrite the same land, whichever tool they come from. One at
 * a time, each starts from what the previous one left behind.
 */
let tail: Promise<void> = Promise.resolve();

/** Jobs report their own failures: one that rejects only lets the next one start. */
export function enqueueEdit(job: () => Promise<void>): void {
  tail = tail.then(job, job);
}
