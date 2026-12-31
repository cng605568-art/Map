/* What every video is made with, frame by frame. */

export const REPORT_EVERY_MS = 120;
const POSTER_WIDTH = 640;

/** Lets the page breathe. Not slowed down in a tab that is out of sight, unlike a timer. */
export function nextTask(): Promise<void> {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(null);
  });
}

/** A still of a 16:9 frame, as a data URL. */
export function takePoster(frame: HTMLCanvasElement): string {
  const canvas = document.createElement("canvas");
  canvas.width = POSTER_WIDTH;
  canvas.height = (POSTER_WIDTH * 9) / 16;
  canvas.getContext("2d")?.drawImage(frame, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.8);
}
