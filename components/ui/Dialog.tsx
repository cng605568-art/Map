"use client";

import { X } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import { cx } from "@/lib/utils";
import { IconButton } from "./IconButton";

interface DialogProps {
  open: boolean;
  onClose(): void;
  title: string;
  className?: string;
  children: ReactNode;
}

/**
 * Native modal dialog: focus trap, Escape and top layer come from the browser.
 * Focus starts on the element marked data-autofocus, if there is one.
 */
export function Dialog({ open, onClose, title, className, children }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const pressedOutside = useRef(false);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      dialog.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    }
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      aria-label={title}
      onClose={onClose}
      // Selecting text and letting go over the backdrop must not close it.
      onPointerDown={(e) => {
        pressedOutside.current = e.target === ref.current;
      }}
      onClick={(e) => {
        if (e.target === ref.current && pressedOutside.current) onClose();
      }}
      className={cx(
        "m-auto max-h-[85dvh] w-[min(560px,calc(100vw-32px))] overflow-hidden rounded-panel border border-white/15 bg-chrome-900 p-0 text-chrome-100 shadow-2xl",
        "backdrop:bg-black/60",
        className,
      )}
    >
      {open && (
        <div className="flex max-h-[85dvh] flex-col">
          <header className="flex shrink-0 items-center justify-between border-b border-white/10 py-2 pr-2 pl-4">
            <h2 className="text-[15px] font-semibold">{title}</h2>
            <IconButton label="Close" onClick={onClose}>
              <X size={16} aria-hidden />
            </IconButton>
          </header>
          <div className="overflow-y-auto overscroll-contain p-4">{children}</div>
        </div>
      )}
    </dialog>
  );
}
