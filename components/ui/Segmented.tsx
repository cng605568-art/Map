import type { ReactNode } from "react";
import { cx } from "@/lib/utils";
import { radioKeys } from "./radioKeys";

interface SegmentedProps<T extends string | number> {
  label: string;
  value: T;
  options: readonly { value: T; label: ReactNode; title?: string }[];
  onChange(value: T): void;
  className?: string;
}

/** The chosen option is lit, not white: white is kept for tools and main actions. */
export function Segmented<T extends string | number>({
  label,
  value,
  options,
  onChange,
  className,
}: SegmentedProps<T>) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      onKeyDown={radioKeys}
      className={cx(
        "inline-flex rounded-control bg-chrome-800 p-0.5 pointer-coarse:p-0",
        className,
      )}
    >
      {options.map((option) => {
        const checked = option.value === value;
        return (
          <button
            key={String(option.value)}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={checked ? 0 : -1}
            data-tip={option.title}
            onClick={() => onChange(option.value)}
            className={cx(
              "inline-flex h-7 flex-1 items-center justify-center gap-1.5 rounded-[3px] px-2.5 text-[13px] font-medium transition-colors pointer-coarse:h-10",
              checked
                ? "bg-chrome-600 text-white"
                : "text-chrome-300 hover:text-white active:bg-white/8",
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
