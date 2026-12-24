import { useState } from "react";
import { useWarStore } from "@/store/warStore";

export interface LiveEdit {
  /** A gesture is starting: the next change opens a new undo step. */
  begin(): void;
  /** Applies one live change, checkpointing first if this is the gesture's first. */
  apply(change: () => void): void;
}

/** One undo step per gesture, and none at all for a press that changes nothing. */
export function createLiveEdit(): LiveEdit {
  let armed = true;
  return {
    begin: () => {
      armed = true;
    },
    apply: (change) => {
      if (armed) useWarStore.getState().checkpoint();
      armed = false;
      change();
    },
  };
}

export function useLiveEdit(): LiveEdit {
  const [edit] = useState(createLiveEdit);
  return edit;
}
