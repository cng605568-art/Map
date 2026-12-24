import { useId } from "react";

interface SliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  /** Text shown at the right, e.g. "60 km". Defaults to the number. */
  display?: string;
  disabled?: boolean;
  onChange(value: number): void;
  /** Fires once when a drag or key press begins: the place to checkpoint undo. */
  onStart?(): void;
}

export function Slider({
  label,
  value,
  min,
  max,
  step = 1,
  display,
  disabled,
  onChange,
  onStart,
}: SliderProps) {
  const id = useId();
  const percent = ((value - min) / (max - min)) * 100;
  return (
    <div className="grid gap-1.5">
      <div className="flex items-baseline justify-between text-[13px]">
        <label htmlFor={id} className="text-chrome-300">
          {label}
        </label>
        <output htmlFor={id} className="font-medium tabular-nums text-chrome-100">
          {display ?? value}
        </output>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        aria-valuetext={display}
        onPointerDown={onStart}
        onKeyDown={(e) => {
          if (!e.repeat && /^(Arrow|Page|Home|End)/.test(e.key)) onStart?.();
        }}
        onChange={(e) => onChange(Number(e.target.value))}
        className="slider"
        style={{ "--fill": `${percent}%` } as React.CSSProperties}
      />
    </div>
  );
}
