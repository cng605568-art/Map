import type { TerritoryMap } from "@/types/war";
import type { AdvanceFilm } from "./types";

const films = new WeakMap<readonly TerritoryMap[], AdvanceFilm>();

/** Files the film of a transition under the in-between states it was worked out with. */
export function keepFilm(states: readonly TerritoryMap[], film: AdvanceFilm): void {
  films.set(states, film);
}

export function filmOf(states: readonly TerritoryMap[] | undefined): AdvanceFilm | null {
  return (states && films.get(states)) ?? null;
}

/** The buffers in a film, which can change threads without being copied. */
export function filmBuffers({ still, moving, fields }: AdvanceFilm): ArrayBuffer[] {
  return [
    ...[...still, ...moving].flatMap(({ mesh }) => [mesh.points.buffer, mesh.triangles.buffer]),
    ...fields.map((field) => field.value.buffer),
  ];
}
