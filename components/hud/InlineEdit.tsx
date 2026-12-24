"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

interface InlineEditProps<T> {
  /** What is being edited, e.g. "Red Faction casualties". */
  label: string;
  /** Read when editing starts, so callers need not re-render for every change. */
  getText(): string;
  /** Null means "not valid": Enter keeps the field open, leaving it reverts. */
  parse(text: string): T | null;
  onCommit(value: T): void;
  /** Shown under the field after Enter on something `parse` refused. */
  invalidHint: string;
  /** Turns a key press into a new draft, e.g. arrows stepping a date. */
  onDraftKey?(event: KeyboardEvent, draft: string): string | null;
  onButtonKeyDown?(event: KeyboardEvent): void;
  onButtonKeyUp?(event: KeyboardEvent): void;
  onButtonBlur?(): void;
  children: ReactNode;
}

interface Session {
  initial: string;
  draft: string;
  invalid: boolean;
  /** Opened with Enter/Space: hand focus back to the button afterwards. */
  fromKeyboard: boolean;
}

/** Text that becomes an input in place, without moving a single glyph. */
export function InlineEdit<T>({
  label,
  getText,
  parse,
  onCommit,
  invalidHint,
  onDraftKey,
  onButtonKeyDown,
  onButtonKeyUp,
  onButtonBlur,
  children,
}: InlineEditProps<T>) {
  const [session, setSession] = useState<Session | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const hintId = useId();
  const editing = session !== null;

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus();
      inputRef.current?.select();
    } else if (restoreFocus.current) {
      restoreFocus.current = false;
      buttonRef.current?.focus();
    }
  }, [editing]);

  if (!session) {
    return (
      <button
        ref={buttonRef}
        type="button"
        className="hud-edit-button"
        title="Click to edit"
        onClick={(e) => {
          const initial = getText();
          // A synthesised click (Enter or Space) carries no click count.
          setSession({ initial, draft: initial, invalid: false, fromKeyboard: e.detail === 0 });
        }}
        onKeyDown={onButtonKeyDown}
        onKeyUp={onButtonKeyUp}
        onBlur={onButtonBlur}
      >
        {children}
        <span className="sr-only"> {label}</span>
      </button>
    );
  }

  const close = (viaKey: boolean) => {
    restoreFocus.current = viaKey && session.fromKeyboard;
    setSession(null);
  };

  /** Returns false when the draft was refused. */
  const commit = (): boolean => {
    if (session.draft.trim() === session.initial.trim()) return true;
    const value = parse(session.draft);
    if (value === null) return false;
    onCommit(value);
    return true;
  };

  return (
    <span className="hud-edit-field">
      <span aria-hidden className="hud-edit-mirror">
        {session.draft || " "}
      </span>
      <input
        ref={inputRef}
        className="hud-edit-input"
        aria-label={label}
        aria-invalid={session.invalid || undefined}
        aria-describedby={session.invalid ? hintId : undefined}
        value={session.draft}
        size={1}
        spellCheck={false}
        autoComplete="off"
        enterKeyHint="done"
        onChange={(e) => setSession({ ...session, draft: e.target.value, invalid: false })}
        onBlur={() => {
          commit();
          close(false);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            if (commit()) close(true);
            else setSession({ ...session, invalid: true });
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            close(true);
          } else {
            const next = onDraftKey?.(e, session.draft) ?? null;
            if (next !== null) {
              e.preventDefault();
              setSession({ ...session, draft: next, invalid: false });
            }
          }
        }}
      />
      {session.invalid && (
        <span id={hintId} role="alert" className="hud-edit-hint">
          {invalidHint}
        </span>
      )}
    </span>
  );
}
