"use client";

import { useState } from "react";
import { cx, flagUrl } from "@/lib/utils";
import type { Flag } from "@/types/war";

interface FlagImageProps {
  flag: Flag;
  /** Shown as a flat swatch when there is no image or it fails to load. */
  fallbackColor?: string;
  /** Size and any border belong to the caller, e.g. "h-8 w-12". */
  className?: string;
  width?: 80 | 160 | 320;
}

/** Crisp rectangular flag. Never shows a broken-image icon. */
export function FlagImage({ flag, fallbackColor, className, width = 160 }: FlagImageProps) {
  const url = flagUrl(flag, width);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);

  if (!url || failedUrl === url) {
    return (
      <span
        role="img"
        aria-label={flag.label}
        className={cx("inline-block shrink-0", className)}
        style={{ background: fallbackColor ?? "#3a4350" }}
      />
    );
  }
  return (
    // Flags come from arbitrary hosts and data URLs, so next/image adds nothing here.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={url}
      alt={flag.label}
      title={flag.label}
      draggable={false}
      onError={() => setFailedUrl(url)}
      className={cx("inline-block shrink-0 object-cover", className)}
    />
  );
}
