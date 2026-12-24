import type { Map as MapLibreMap } from "maplibre-gl";
import { useWarStore } from "@/store/warStore";
import type { CameraPose } from "@/types/war";
import { isReframing, poseToMapCamera, readPose, TO_STORED_POSE } from "./stageFraming";

const FLIGHT_MS = 1400;

function samePose(a: CameraPose, b: CameraPose): boolean {
  return (
    Math.abs(a.center[0] - b.center[0]) < 1e-5 &&
    Math.abs(a.center[1] - b.center[1]) < 1e-5 &&
    Math.abs(a.zoom - b.zoom) < 1e-3 &&
    Math.abs(a.bearing - b.bearing) < 0.05 &&
    Math.abs(a.pitch - b.pitch) < 0.05
  );
}

/**
 * Two-way camera binding. Poses written by the map are remembered by reference,
 * so any other object found in the store came from outside (a loaded project)
 * and moves the map instead.
 */
export function attachCameraSync(map: MapLibreMap): () => void {
  let known = useWarStore.getState().camera;

  const publish = () => {
    const state = useWarStore.getState();
    // Playback moves the camera every frame; the final pose is published when it ends.
    if (state.playback.status === "playing" || isReframing()) return;
    const pose = readPose(map);
    if (samePose(pose, known)) return;
    known = pose;
    state.setCamera(pose);
  };

  const follow = (camera: CameraPose) => {
    if (camera === known) return;
    known = camera;
    if (samePose(camera, readPose(map))) return;
    const target = poseToMapCamera(camera);
    // A project restored while the page is still opening should not swoop in.
    if (map.loaded()) map.flyTo({ ...target, duration: FLIGHT_MS }, TO_STORED_POSE);
    else map.jumpTo(target);
  };

  map.on("moveend", publish);
  const unsubscribeCamera = useWarStore.subscribe((s) => s.camera, follow);
  const unsubscribePlayback = useWarStore.subscribe((s) => s.playback.status, publish);

  return () => {
    map.off("moveend", publish);
    unsubscribeCamera();
    unsubscribePlayback();
  };
}
