import type { ButtonHTMLAttributes, ReactNode } from "react";
import { cx } from "@/lib/utils";

type Variant = "solid" | "quiet" | "danger" | "accent";

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  icon?: ReactNode;
  /** Shown as a tooltip, and read out as the description. */
  title?: string;
}

const VARIANTS: Record<Variant, string> = {
  solid:
    "bg-chrome-800 border-white/12 text-chrome-100 enabled:hover:bg-chrome-700 enabled:active:bg-chrome-600",
  quiet:
    "bg-transparent border-transparent text-chrome-300 enabled:hover:bg-white/8 enabled:hover:text-white enabled:active:bg-white/16",
  danger:
    "bg-transparent border-red-400/30 text-red-300 enabled:hover:bg-red-500/15 enabled:active:bg-red-500/25",
  accent:
    "bg-white border-white text-chrome-950 enabled:hover:bg-chrome-100 enabled:active:bg-chrome-300",
};

export function Button({
  variant = "solid",
  icon,
  className,
  children,
  title,
  type = "button",
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      data-tip={title}
      aria-description={title}
      className={cx(
        "inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-control border px-2.5 text-[13px] font-medium transition-colors pointer-coarse:h-10",
        "disabled:opacity-40",
        VARIANTS[variant],
        className,
      )}
      {...rest}
    >
      {icon}
      {children}
    </button>
  );
}
