import { cx } from "@/lib/utils";

interface SwitchProps {
  label: string;
  /** One short line on what it does, when the label is not enough. */
  hint?: string;
  checked: boolean;
  disabled?: boolean;
  onChange(checked: boolean): void;
}

export function Switch({ label, hint, checked, disabled, onChange }: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="group flex w-full items-start justify-between gap-3 py-1 text-left text-[13px] disabled:opacity-40"
    >
      <span className="grid gap-0.5">
        <span className="text-chrome-100">{label}</span>
        {hint && <span className="text-xs leading-snug text-chrome-400">{hint}</span>}
      </span>
      {/* The transparent borders appear in Windows high contrast mode, which drops backgrounds. */}
      <span
        aria-hidden
        className={cx(
          "relative mt-0.5 h-4 w-7 shrink-0 rounded-full border border-transparent transition-colors",
          checked ? "bg-accent" : "bg-chrome-600 group-enabled:group-hover:bg-chrome-400/60",
        )}
      >
        {/* Dark when on: an accent can be white or yellow, but never dark. */}
        <span
          className={cx(
            "absolute top-px left-px size-3 rounded-full border border-transparent transition",
            checked ? "translate-x-3 bg-chrome-950" : "bg-white",
          )}
        />
      </span>
    </button>
  );
}
