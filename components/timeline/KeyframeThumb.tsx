import { useEffect, useRef } from "react";
import { useMapStore } from "@/store/mapStore";
import { useWarStore } from "@/store/warStore";
import type { CameraPose, TerritoryMap } from "@/types/war";
import { requestThumbnail, THUMB_HEIGHT, THUMB_WIDTH } from "./thumbnail";

interface KeyframeThumbProps {
  territories: TerritoryMap;
  camera: CameraPose;
}

export function KeyframeThumb({ territories, camera }: KeyframeThumbProps) {
  const ref = useRef<HTMLCanvasElement>(null);
  const factions = useWarStore((s) => s.factions);
  const countries = useMapStore((s) => s.countries);

  useEffect(
    () =>
      requestThumbnail({ territories, camera, factions, countries }, (image) => {
        const canvas = ref.current;
        if (!canvas) return;
        canvas.width = image.width;
        canvas.height = image.height;
        canvas.getContext("2d")?.drawImage(image, 0, 0);
      }),
    [territories, camera, factions, countries],
  );

  return (
    <canvas ref={ref} aria-hidden width={THUMB_WIDTH} height={THUMB_HEIGHT} className="kf-thumb" />
  );
}
