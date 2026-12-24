import type { ButtonHTMLAttributes, ReactNode } from "react";
import { cx } from "@/lib/utils";

interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  /** Accessible name, also shown as the tooltip. */
  label: string;
  /** Keyboard hint appended to the tooltip, e.g. "Ctrl+Z". */
  shortcut?: string;
  active?: boolean;
  size?: "sm" | "md" | "lg";
  children: ReactNode;
}

/** Fingers get 40 px whatever the size. */
const SIZES = {
  sm: "size-7 pointer-coarse:size-10",
  md: "size-8 pointer-coarse:size-10",
  lg: "size-10",
} as const;

/** "Ctrl+Z" -> "Control+Z", as aria-keyshortcuts spells it. */
function ariaShortcut(shortcut: string | undefined): string | undefined {
  return shortcut?.replace("Ctrl", "Control").replace("⌘", "Meta+");
}

export function IconButton({
  label,
  shortcut,
  active,
  size = "md",
  className,
  children,
  type = "button",
  ...rest
}: IconButtonProps) {
  return (
    <button
      type={type}
      aria-label={label}
      aria-pressed={active}
      aria-keyshortcuts={ariaShortcut(shortcut)}
      data-tip={shortcut ? `${label} (${shortcut})` : label}
      className={cx(
        "inline-grid shrink-0 place-items-center rounded-control transition-colors",
        "disabled:opacity-35",
        SIZES[size],
        active
          ? "bg-chrome-600 text-white"
          : "text-chrome-300 enabled:hover:bg-white/10 enabled:hover:text-white enabled:active:bg-white/18",
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
}
