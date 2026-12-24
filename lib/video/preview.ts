/** The canvas on the page that shows a video while it is being made, if there is one. */
export const previewScreen: { canvas: HTMLCanvasElement | null } = { canvas: null };

/** Shows a frame, much smaller than it is. */
export function showPreview(frame: HTMLCanvasElement): void {
  const { canvas } = previewScreen;
  canvas?.getContext("2d")?.drawImage(frame, 0, 0, canvas.width, canvas.height);
}
