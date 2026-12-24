"use client";

import { useEffect, useRef, useState } from "react";
import { useWarStore } from "@/store/warStore";
import { decodeImage } from "./pipSource";

export interface PipLayer {
  key: number;
  value: string;
  /** The first picture arrives with the frame; later ones fade over the last. */
  first: boolean;
}

function pushLayer(layers: PipLayer[], value: string, key: number): PipLayer[] {
  if (layers[layers.length - 1]?.value === value) return layers;
  // Quick scrubbing can outrun the fades; two old layers are plenty to fade from.
  return [...layers.slice(-2), { key, value, first: layers.length === 0 }];
}

/**
 * Follows the scene's picture, but only swaps once the next one is decoded, so
 * there is never an empty frame between two pictures.
 */
export function usePipLayers(src: string, caption: string) {
  const [images, setImages] = useState<PipLayer[]>([]);
  const [captions, setCaptions] = useState<PipLayer[]>([]);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const nextKey = useRef(0);

  useEffect(() => {
    if (!src) {
      setFailedSrc(null);
      return;
    }
    let stale = false;
    decodeImage(src).then(
      () => {
        if (stale) return;
        nextKey.current += 1;
        const key = nextKey.current;
        setFailedSrc(null);
        setImages((layers) => pushLayer(layers, src, key));
        setCaptions((layers) => pushLayer(layers, caption, key));
      },
      () => {
        if (!stale) setFailedSrc(src);
      },
    );
    return () => {
      stale = true;
    };
  }, [src, caption]);

  const failed = src !== "" && failedSrc === src;
  return {
    images,
    captions,
    failed,
    /** The picture has left the scene and only its fade-out remains. */
    leaving: (src === "" || failed) && images.length > 0,
    /** The given image now covers everything beneath it. */
    settleImage: (key: number) =>
      setImages((layers) => layers.slice(Math.max(0, layers.findIndex((l) => l.key === key)))),
    dropCaption: (key: number) => setCaptions((layers) => layers.filter((l) => l.key !== key)),
    clear: () => {
      setImages([]);
      setCaptions([]);
    },
  };
}

/** Warms the cache for every keyframe picture, so swaps land on time even at 4x. */
export function usePreloadedKeyframePictures(): void {
  const keyframes = useWarStore((s) => s.keyframes);
  const cache = useRef(new Map<string, HTMLImageElement>());

  useEffect(() => {
    const wanted = new Set<string>();
    for (const { scene } of keyframes) if (scene.pip) wanted.add(scene.pip.src);
    for (const src of [...cache.current.keys()]) if (!wanted.has(src)) cache.current.delete(src);
    for (const src of wanted) {
      if (cache.current.has(src)) continue;
      const image = new Image();
      image.src = src;
      cache.current.set(src, image);
    }
  }, [keyframes]);
}
