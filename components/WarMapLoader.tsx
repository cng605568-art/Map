"use client";

import dynamic from "next/dynamic";
import { AppSkeleton } from "@/components/editor/AppSkeleton";

/** MapLibre touches `window` on import, so the whole editor is client-only. */
const WarMapApp = dynamic(() => import("@/components/WarMapApp"), {
  ssr: false,
  loading: () => <AppSkeleton />,
});

export function WarMapLoader() {
  return <WarMapApp />;
}
