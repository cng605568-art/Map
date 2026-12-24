"use client";

import { useEffect } from "react";
import { cx } from "@/lib/utils";
import { useWarStore } from "@/store/warStore";
import type { Toast } from "@/types/war";

const TONES: Record<Toast["tone"], string> = {
  info: "border-white/20",
  success: "border-emerald-400/50",
  error: "border-red-400/70",
};

function ToastItem({ toast }: { toast: Toast }) {
  const dismiss = useWarStore((s) => s.dismissToast);
  useEffect(() => {
    const timer = setTimeout(() => dismiss(toast.id), toast.tone === "error" ? 8000 : 4500);
    return () => clearTimeout(timer);
  }, [toast, dismiss]);
  return (
    <button
      type="button"
      onClick={() => dismiss(toast.id)}
      className={cx(
        "pointer-events-auto max-w-sm rounded-control border bg-chrome-900 px-3 py-2 text-left text-[13px] text-chrome-100 shadow-xl transition-colors hover:bg-chrome-800 pointer-coarse:min-h-10",
        TONES[toast.tone],
      )}
    >
      {toast.message}
    </button>
  );
}

/** Sits just above the dock. globals.css places it, and hides it in cinema mode. */
export function Toaster() {
  const toasts = useWarStore((s) => s.toasts);
  return (
    <div aria-live="polite" className="toaster">
      {toasts.map((toast) => (
        <ToastItem key={toast.id} toast={toast} />
      ))}
    </div>
  );
}
