"use client";

import { useEffect, useEffectEvent, useRef, useState, type Ref } from "react";
import { TextField } from "@/components/ui/TextField";
import { formatCount, isHexColor, parseCount } from "@/lib/utils";

interface CommitFieldProps<T extends string | number> {
  label: string;
  hideLabel?: boolean;
  value: T;
  format(value: T): string;
  /** Null marks the text as invalid; it is then discarded on blur. */
  parse(text: string): T | null;
  onCommit(value: T): void;
  /** Shown while the text does not parse. */
  invalidMessage: string;
  disabled?: boolean;
  inputRef?: Ref<HTMLInputElement>;
  inputMode?: "text" | "numeric" | "decimal";
  className?: string;
}

/**
 * Text field that holds a draft while focused and commits on Enter or blur, so
 * one edit is one undo step. Escape discards the draft.
 */
export function CommitField<T extends string | number>({
  label,
  hideLabel = true,
  value,
  format,
  parse,
  onCommit,
  invalidMessage,
  disabled,
  inputRef,
  inputMode = "text",
  className,
}: CommitFieldProps<T>) {
  const [draft, setDraft] = useState<string | null>(null);
  const discard = useRef(false);
  const invalid = draft !== null && parse(draft) === null;

  return (
    <TextField
      ref={inputRef}
      label={label}
      hideLabel={hideLabel}
      value={draft ?? format(value)}
      error={invalid ? invalidMessage : null}
      disabled={disabled}
      inputMode={inputMode}
      autoComplete="off"
      spellCheck={false}
      className={className}
      onFocus={(e) => {
        discard.current = false;
        setDraft(e.currentTarget.value);
      }}
      onChange={(e) => setDraft(e.target.value)}
      onKeyDown={(e) => {
        if (e.key !== "Enter" && e.key !== "Escape") return;
        discard.current = e.key === "Escape";
        // Escape belongs to the field here, not to the sheet around it.
        e.stopPropagation();
        e.currentTarget.blur();
      }}
      onBlur={() => {
        const next = draft === null || discard.current ? null : parse(draft);
        if (next !== null && next !== value) onCommit(next);
        setDraft(null);
      }}
    />
  );
}

export function CountField(
  props: Omit<CommitFieldProps<number>, "format" | "parse" | "invalidMessage" | "inputMode">,
) {
  return (
    <CommitField
      {...props}
      format={formatCount}
      parse={parseCount}
      invalidMessage="Use a number like 250,000 or 1.6m"
      className="tabular-nums"
    />
  );
}

/** Accepts "#dc2626", "dc2626" and the short "#d22". */
function parseHex(text: string): string | null {
  const digits = text.trim().replace(/^#/, "").toLowerCase();
  const full = digits.length === 3 ? digits.replace(/./g, "$&$&") : digits;
  return isHexColor(`#${full}`) ? `#${full}` : null;
}

interface ColorFieldProps {
  label: string;
  value: string;
  /** Preset swatches offered inside the browser's own colour picker. */
  presetsId: string;
  onCommit(value: string): void;
}

/** Swatch that opens the native picker, plus a hex field. */
export function ColorField({ label, value, presetsId, onCommit }: ColorFieldProps) {
  const ref = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<string | null>(null);

  const commit = useEffectEvent((next: string) => {
    setPreview(null);
    if (next !== value) onCommit(next);
  });

  // React's onChange is the `input` event and fires for every pixel of a drag.
  // The native `change` event fires once the picker settles: one undo step.
  useEffect(() => {
    const input = ref.current;
    if (!input) return;
    const onSettled = () => commit(input.value);
    input.addEventListener("change", onSettled);
    return () => input.removeEventListener("change", onSettled);
  }, []);

  const shown = preview ?? value;
  return (
    <div className="flex min-w-0 items-start gap-1.5">
      <span
        className="color-swatch relative size-8 shrink-0 rounded-control border border-white/20"
        style={{ background: shown }}
      >
        <input
          ref={ref}
          type="color"
          aria-label={`${label} picker`}
          list={presetsId}
          value={shown}
          onChange={(e) => setPreview(e.target.value)}
          className="absolute inset-0 size-full cursor-pointer opacity-0"
        />
      </span>
      <div className="min-w-0 flex-1">
        <CommitField
          label={`${label} hex`}
          value={shown}
          format={(hex) => hex.toUpperCase()}
          parse={parseHex}
          onCommit={onCommit}
          invalidMessage="Use a hex like #DC2626"
          className="tabular-nums"
        />
      </div>
    </div>
  );
}
