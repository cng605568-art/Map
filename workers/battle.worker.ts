import { type BattleOrder, type BattleReply, fight } from "@/lib/battle/fight";

/** Works out whole wars away from the page, so that the map never stutters meanwhile. */
self.addEventListener("message", ({ data }: MessageEvent<{ job: number; order: BattleOrder }>) => {
  const { job, order } = data;
  fight(order).then(
    (result) => self.postMessage({ job, result } satisfies BattleReply),
    (error: unknown) => {
      const message = error instanceof Error ? error.message : "The battle could not be worked out.";
      self.postMessage({ job, error: message } satisfies BattleReply);
    },
  );
});
