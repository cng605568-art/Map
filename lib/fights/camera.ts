import type { FightCue } from "@/lib/battle/types";
import { interpolateCamera } from "@/lib/interpolate";
import type { CameraPose } from "@/types/war";
import { type FightMoment } from "./scenes";

/** The map falls towards the place of the fight, and comes back up after it. */
export function divePose(pose: CameraPose, cue: FightCue, moment: FightMoment): CameraPose {
  const { approach, zoom } = moment;
  const target = { ...pose, center: cue.at };
  const { center } = approach > 0 ? interpolateCamera(pose, target, approach) : pose;
  return { ...pose, center, zoom: pose.zoom + zoom };
}
