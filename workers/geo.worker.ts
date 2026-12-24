import { createGeoHost } from "@/lib/geo/host";
import type { EngineRequest } from "@/lib/geo/protocol";

/** Thin shell: all behaviour lives in lib/geo/host.ts, where it can be tested. */
const host = createGeoHost((reply, transfer) => {
  self.postMessage(reply, { transfer });
});

self.addEventListener("message", (event: MessageEvent<EngineRequest>) => {
  host.receive(event.data);
});
