import { useId, type InputHTMLAttributes, type Ref } from "react";
import { cx } from "@/lib/utils";

interface TextFieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
  /** Visually hide the label but keep it for screen readers. */
  hideLabel?: boolean;
  error?: string | null;
  ref?: Ref<HTMLInputElement>;
}

export function TextField({ label, hideLabel, error, className, ...rest }: TextFieldProps) {
  const id = useId();
  return (
    <div className="grid gap-1.5">
      <label htmlFor={id} className={cx("text-[13px] text-chrome-300", hideLabel && "sr-only")}>
        {label}
      </label>
      <input
        id={id}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        className={cx(
          "h-8 w-full min-w-0 rounded-control border bg-chrome-950 px-2 text-[13px] text-chrome-100 placeholder:text-chrome-400",
          "transition-colors focus:outline-none disabled:opacity-45 pointer-coarse:h-10",
          error ? "border-red-400" : "border-white/12 hover:border-white/25 focus:border-accent",
          className,
        )}
        {...rest}
      />
      {error && (
        <p id={`${id}-error`} className="text-xs text-red-300">
          {error}
        </p>
      )}
    </div>
  );
}
