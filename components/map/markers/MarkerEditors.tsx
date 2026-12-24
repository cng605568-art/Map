import { ArrowLeftRight, Copy, Spline, Trash2 } from "lucide-react";
import type { Map as MapLibreMap } from "maplibre-gl";
import { useRef, useState } from "react";
import { BATTLE_ICONS } from "@/components/map/BattleIcons";
import { Button } from "@/components/ui/Button";
import { Slider } from "@/components/ui/Slider";
import { TextField } from "@/components/ui/TextField";
import { MARKER_ROTATION_LIMIT, MARKER_SCALE_MAX, MARKER_SCALE_MIN } from "@/lib/constants";
import { cx, formatCount, parseCount } from "@/lib/utils";
import { useWarStore } from "@/store/warStore";
import type { BattleStamp, StampKind, TroopMarker } from "@/types/war";
import { duplicateMarker, patchMarker, type MarkerTarget } from "./markerActions";
import { normalizeDegrees } from "./markerMath";
import { alignToFront } from "./useMarkerPlacement";
import { useLiveEdit } from "./useLiveEdit";

const STAMP_KINDS = Object.keys(BATTLE_ICONS) as StampKind[];

/** Drawn from the side, so they face left or right rather than any heading. */
export const SIDE_ON: ReadonlySet<StampKind> = new Set(["tank", "ship", "artillery", "infantry"]);

function RotationSlider({
  target,
  rotation,
  limit,
}: {
  target: MarkerTarget;
  rotation: number;
  limit: number;
}) {
  const edit = useLiveEdit();
  return (
    <Slider
      label="Rotation"
      value={Math.round(rotation)}
      min={-limit}
      max={limit}
      display={`${Math.round(rotation)}°`}
      onStart={edit.begin}
      onChange={(next) => edit.apply(() => patchMarker(target, { rotation: next }, true))}
    />
  );
}

function SizeSlider({ target, scale }: { target: MarkerTarget; scale: number }) {
  const edit = useLiveEdit();
  return (
    <Slider
      label="Size"
      value={scale}
      min={MARKER_SCALE_MIN}
      max={MARKER_SCALE_MAX}
      step={0.05}
      display={`${Math.round(scale * 100)}%`}
      onStart={edit.begin}
      onChange={(next) => edit.apply(() => patchMarker(target, { scale: next }, true))}
    />
  );
}

function Actions({ map, target }: { map: MapLibreMap; target: MarkerTarget }) {
  return (
    <div className="flex justify-between border-t border-white/10 p-1.5">
      <Button
        variant="quiet"
        icon={<Copy size={14} aria-hidden />}
        onClick={() => duplicateMarker(map, target)}
      >
        Duplicate
      </Button>
      <Button
        variant="quiet"
        className="hover:text-red-300"
        icon={<Trash2 size={14} aria-hidden />}
        onClick={() => useWarStore.getState().removeMarker(target)}
      >
        Delete
      </Button>
    </div>
  );
}

/** Updates the map as you type. Escape takes the whole edit back. */
function ValueField({ troop }: { troop: TroopMarker }) {
  const [draft, setDraft] = useState<string | null>(null);
  const edit = useLiveEdit();
  /** The undo stack as this edit left it; if it is still on top, Escape may pop it. */
  const history = useRef<unknown>(null);

  const invalid =
    draft !== null && draft.trim() !== "" && !draft.endsWith(".") && parseCount(draft) === null;

  return (
    <TextField
      label="Troops"
      inputMode="text"
      autoComplete="off"
      spellCheck={false}
      value={draft ?? formatCount(troop.value)}
      error={invalid ? "Try 249,578, 250k or 1.2m" : null}
      className="h-9 text-[15px] font-semibold tabular-nums"
      onFocus={(event) => {
        edit.begin();
        history.current = null;
        event.currentTarget.select();
      }}
      onChange={(event) => {
        const text = event.target.value;
        setDraft(text);
        const value = parseCount(text);
        if (value === null || value === troop.value) return;
        edit.apply(() => useWarStore.getState().updateTroop(troop.id, { value }, true));
        history.current = useWarStore.getState().past;
      }}
      onBlur={() => setDraft(null)}
      onKeyDown={(event) => {
        const store = useWarStore.getState();
        if (event.key === "Escape" && history.current && history.current === store.past) {
          store.undo();
        }
        if (event.key === "Enter") {
          edit.begin();
          history.current = null;
          setDraft(null);
          event.currentTarget.select();
        }
      }}
    />
  );
}

export function TroopEditor({ map, troop }: { map: MapLibreMap; troop: TroopMarker }) {
  const target: MarkerTarget = { type: "troop", id: troop.id };
  return (
    <>
      <div className="grid gap-3 p-3">
        <ValueField troop={troop} />
        <div className="grid gap-1.5">
          <RotationSlider target={target} rotation={troop.rotation} limit={MARKER_ROTATION_LIMIT} />
          <Button icon={<Spline size={14} aria-hidden />} onClick={() => alignToFront(map, troop)}>
            Align to front
          </Button>
        </div>
        <SizeSlider target={target} scale={troop.scale} />
      </div>
      <Actions map={map} target={target} />
    </>
  );
}

export function StampEditor({ map, stamp }: { map: MapLibreMap; stamp: BattleStamp }) {
  const target: MarkerTarget = { type: "stamp", id: stamp.id };
  return (
    <>
      <div className="grid gap-3 p-3">
        <div role="radiogroup" aria-label="Icon" className="grid grid-cols-4 gap-1">
          {STAMP_KINDS.map((kind) => {
            const { label, Icon } = BATTLE_ICONS[kind];
            const checked = kind === stamp.kind;
            return (
              <button
                key={kind}
                type="button"
                role="radio"
                aria-checked={checked}
                aria-label={label}
                title={label}
                onClick={() => {
                  if (!checked) useWarStore.getState().updateStamp(stamp.id, { kind });
                }}
                className={cx(
                  "grid h-10 place-items-center rounded-control border transition-colors",
                  checked
                    ? "border-accent bg-white/14"
                    : "border-transparent bg-chrome-800 hover:bg-chrome-700",
                )}
              >
                <Icon size={28} />
              </button>
            );
          })}
        </div>
        <div className="grid gap-1.5">
          <RotationSlider target={target} rotation={stamp.rotation} limit={180} />
          {SIDE_ON.has(stamp.kind) && (
            <Button
              icon={<ArrowLeftRight size={14} aria-hidden />}
              onClick={() =>
                patchMarker(target, { rotation: normalizeDegrees(180 - stamp.rotation) })
              }
            >
              Face the other way
            </Button>
          )}
        </div>
        <SizeSlider target={target} scale={stamp.scale} />
      </div>
      <Actions map={map} target={target} />
    </>
  );
}
