"use client";

import { useEffect, useRef } from "react";
import { previewScreen } from "@/lib/video/preview";

/** Shows the video on stage while it is being made, over the map that it is made from. */
export function FilmScreen() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    previewScreen.canvas = ref.current;
    return () => {
      previewScreen.canvas = null;
    };
  }, []);

  return (
    <div className="film-screen">
      <canvas ref={ref} width={960} height={540} aria-label="The video so far" role="img" />
    </div>
  );
}
