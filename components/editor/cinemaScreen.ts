/**
 * On a phone the browser's own bars would end up in the recording, so cinema mode
 * also asks for full screen there. On a computer it does not: recorders usually
 * capture a window, and the top bar has a button for whoever wants it.
 */
let isOurs = false;

/** Must run inside the tap that starts cinema mode. */
export function fillPhoneScreen(): void {
  const root = document.documentElement;
  if (!window.matchMedia("(pointer: coarse)").matches) return;
  if (document.fullscreenElement || typeof root.requestFullscreen !== "function") return;
  root.requestFullscreen({ navigationUI: "hide" }).then(
    () => {
      isOurs = true;
    },
    // Refused, as in some in-app browsers: cinema mode works without it.
    () => undefined,
  );
}

/** Leaves full screen again if cinema mode was what asked for it. */
export function restorePhoneScreen(): void {
  if (!isOurs) return;
  isOurs = false;
  if (document.fullscreenElement) document.exitFullscreen().catch(() => undefined);
}

/** Calls back when the phone's own back gesture has ended our full screen. */
export function onPhoneScreenLeft(callback: () => void): () => void {
  const onChange = () => {
    if (!isOurs || document.fullscreenElement) return;
    isOurs = false;
    callback();
  };
  document.addEventListener("fullscreenchange", onChange);
  return () => document.removeEventListener("fullscreenchange", onChange);
}
