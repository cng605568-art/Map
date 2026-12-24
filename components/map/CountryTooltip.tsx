"use client";

import type { Map as MapLibreMap } from "maplibre-gl";
import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { FlagImage } from "@/components/ui/FlagImage";
import { countryFlag } from "@/lib/constants";
import { useWarStore } from "@/store/warStore";
import { useToolStore } from "./tools/toolStore";

const OFFSET = 16;
const MARGIN = 8;

/** Name and current holder of the country under the pointer. */
export function CountryTooltip({ map }: { map: MapLibreMap }) {
  const hover = useToolStore((s) => s.hover);
  const cinema = useWarStore((s) => s.cinema);
  const ref = useRef<HTMLDivElement>(null);
  const pointer = useRef({ x: 0, y: 0 });

  const place = useCallback(() => {
    const element = ref.current;
    if (!element) return;
    const { x, y } = pointer.current;
    const { clientWidth, clientHeight } = map.getContainer();
    // Flips to the other side of the pointer instead of running off the stage.
    const left =
      x + OFFSET + element.offsetWidth + MARGIN > clientWidth
        ? x - OFFSET - element.offsetWidth
        : x + OFFSET;
    const top =
      y + OFFSET + element.offsetHeight + MARGIN > clientHeight
        ? y - OFFSET - element.offsetHeight
        : y + OFFSET;
    element.style.transform = `translate(${Math.max(MARGIN, left)}px, ${Math.max(MARGIN, top)}px)`;
  }, [map]);

  useEffect(() => {
    const container = map.getCanvasContainer();
    const follow = (event: PointerEvent) => {
      const rect = container.getBoundingClientRect();
      pointer.current = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      place();
    };
    container.addEventListener("pointermove", follow);
    return () => container.removeEventListener("pointermove", follow);
  }, [map, place]);

  // Its width depends on the name, so it is placed again after each change.
  useLayoutEffect(place, [place, hover]);

  if (!hover || cinema) return null;
  return (
    <div ref={ref} className="country-tooltip" role="status">
      {hover.iso2 && (
        <FlagImage
          flag={countryFlag(hover.iso2, "")}
          width={80}
          className="h-[15px] w-[22px] outline outline-1 -outline-offset-1 outline-white/20"
        />
      )}
      <span className="min-w-0">
        <span className="block truncate text-[13px] font-semibold text-white">{hover.name}</span>
        <span className="flex items-center gap-1.5 text-[11px] text-chrome-300">
          {hover.owner && (
            <span
              className="size-1.5 shrink-0 rounded-full"
              style={{ background: hover.owner.color }}
            />
          )}
          {hover.owner ? `Held by ${hover.owner.name}` : "Unclaimed"}
        </span>
      </span>
    </div>
  );
}
