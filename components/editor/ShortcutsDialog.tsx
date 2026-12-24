"use client";

import { Fragment } from "react";
import { Dialog } from "@/components/ui/Dialog";
import { Key } from "./panels/layout";
import { isApple, useEditorUi } from "./projectActions";

interface Shortcut {
  action: string;
  /** Alternatives, each a sequence of key caps and joining words. */
  keys: readonly (readonly string[])[];
}

interface Group {
  title: string;
  shortcuts: readonly Shortcut[];
}

function shortcutGroups(): readonly Group[] {
  const apple = isApple();
  const mod = apple ? "⌘" : "Ctrl";
  return [
    {
      title: "Tools",
      shortcuts: [
        { action: "Navigate", keys: [["V"]] },
        { action: "Assign countries", keys: [["C"]] },
        { action: "Brush", keys: [["B"]] },
        { action: "Troop counters", keys: [["T"]] },
        { action: "Battle stamps", keys: [["S"]] },
        { action: "Release a clicked country", keys: [["Alt", "click"]] },
        { action: "Pick a faction", keys: [["1", "to", "9"]] },
      ],
    },
    {
      title: "Brush",
      shortcuts: [
        { action: "Smaller, larger by 5 km", keys: [["["], ["]"]] },
        { action: "Smaller, larger by 25 km", keys: [["Shift", "["], ["Shift", "]"]] },
        { action: "Paint or erase", keys: [["E"]] },
        { action: "Swap paint and erase while held", keys: [["Shift", "drag"]] },
        { action: "Move the map", keys: [["Space", "drag"]] },
      ],
    },
    {
      title: "Time-lapse",
      shortcuts: [
        { action: "Capture keyframe", keys: [["K"]] },
        { action: "Play or pause", keys: [["Space"]] },
        { action: "Previous, next keyframe", keys: [[","], ["."]] },
        { action: "Cinema mode on or off", keys: [["H"]] },
      ],
    },
    {
      title: "Editing and files",
      shortcuts: [
        { action: "Undo", keys: [[mod, "Z"]] },
        { action: "Redo", keys: [[mod, "Shift", "Z"], ...(apple ? [] : [["Ctrl", "Y"]])] },
        { action: "Delete selected counter or stamp", keys: [["Del"]] },
        { action: "Clear selection, leave cinema mode", keys: [["Esc"]] },
        { action: "Save project file", keys: [[mod, "S"]] },
        { action: "Open project file", keys: [[mod, "O"]] },
        { action: "Show this list", keys: [["?"]] },
      ],
    },
  ];
}

const WORDS = new Set(["click", "drag", "to"]);

function Keys({ keys }: Pick<Shortcut, "keys">) {
  return (
    <span className="flex shrink-0 items-center gap-1.5">
      {keys.map((combo) => (
        <span key={combo.join("+")} className="flex items-center gap-0.5">
          {combo.map((key) => (
            <Fragment key={key}>
              {WORDS.has(key) ? (
                <span className="px-0.5 text-xs text-chrome-400">{key}</span>
              ) : (
                <Key>{key}</Key>
              )}
            </Fragment>
          ))}
        </span>
      ))}
    </span>
  );
}

export function ShortcutsDialog() {
  const open = useEditorUi((s) => s.dialog?.type === "shortcuts");
  const close = useEditorUi((s) => s.close);
  return (
    <Dialog
      open={open}
      onClose={() => close("shortcuts")}
      title="Keyboard shortcuts"
      className="!w-[min(720px,calc(100vw-32px))]"
    >
      <div className="shortcut-groups">
        {shortcutGroups().map((group) => (
          <section key={group.title} aria-label={group.title}>
            <h3 className="pb-1.5 text-[13px] font-semibold">{group.title}</h3>
            <dl className="text-[13px]">
              {group.shortcuts.map(({ action, keys }) => (
                <div
                  key={action}
                  className="flex min-h-8 items-center justify-between gap-4 border-t border-white/8 py-1"
                >
                  <dt className="text-chrome-300">{action}</dt>
                  <dd>
                    <Keys keys={keys} />
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Dialog>
  );
}
