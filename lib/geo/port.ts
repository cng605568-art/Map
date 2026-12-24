import type { EngineReply, EngineRequest } from "./protocol";

/** A line to a geometry engine, wherever it runs. */
export interface EnginePort {
  /** False when the engine shares this thread because no worker could be used. */
  readonly remote: boolean;
  post(request: EngineRequest, transfer: ArrayBuffer[]): void;
  close(): void;
}

interface PortEvents {
  onReply(reply: EngineReply): void;
  /** The engine is gone. No further replies will come from this port. */
  onLost(reason: Error): void;
}

export type OpenPort = (events: PortEvents) => EnginePort;

/** Throws when the browser refuses to create the worker. */
export const openWorkerPort: OpenPort = (events) => {
  const worker = new Worker(new URL("../../workers/geo.worker.ts", import.meta.url), {
    type: "module",
  });
  let open = true;
  const close = () => {
    open = false;
    worker.terminate();
  };
  const lose = (reason: string) => {
    if (!open) return;
    close();
    events.onLost(new Error(reason));
  };
  worker.addEventListener("message", (event: MessageEvent<EngineReply>) => {
    if (open) events.onReply(event.data);
  });
  worker.addEventListener("error", (event) => {
    event.preventDefault();
    lose(event.message || "The geometry worker could not be started.");
  });
  worker.addEventListener("messageerror", () => lose("The geometry worker sent unreadable data."));
  return {
    remote: true,
    post: (request, transfer) => worker.postMessage(request, transfer),
    close,
  };
};

/**
 * The same engine on this thread. Its code is only fetched when it is needed, and every
 * request still takes a turn of the event loop so that callers see the same order of events.
 */
export const openInlinePort: OpenPort = (events) => {
  let open = true;
  const host = import("./host").then(({ createGeoHost }) =>
    createGeoHost((reply) => {
      if (open) events.onReply(reply);
    }),
  );
  let queue: Promise<void> = Promise.resolve();
  host.catch((error: unknown) => {
    if (!open) return;
    open = false;
    events.onLost(error instanceof Error ? error : new Error("The geometry engine did not load."));
  });
  return {
    remote: false,
    post: (request) => {
      queue = queue
        .then(() => host)
        .then(
          (engine) =>
            new Promise<void>((resolve) => {
              setTimeout(() => {
                if (open) engine.receive(request);
                resolve();
              }, 0);
            }),
        )
        .catch(() => undefined);
    },
    close: () => {
      open = false;
    },
  };
};
