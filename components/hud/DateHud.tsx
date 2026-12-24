"use client";

import { useRef, useState, type KeyboardEvent } from "react";
import { useWarStore } from "@/store/warStore";
import { shiftDateText } from "./dateText";
import { InlineEdit } from "./InlineEdit";
import { PipFrame } from "./PipFrame";
import { useHudEditable, usePaintingAttribute } from "./useHudMode";
import "./hud.css";

/** The date one arrow press away, or null when the key or the text is not a date step. */
function stepDate(event: KeyboardEvent, text: string): string | null {
  if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return null;
  if (event.ctrlKey || event.metaKey || event.altKey) return null;
  return shiftDateText(
    text,
    event.shiftKey ? "month" : "day",
    event.key === "ArrowUp" ? 1 : -1,
  );
}

function EditableDate({ date }: { date: string }) {
  const setDate = useWarStore((s) => s.setDate);
  // Holding an arrow key previews locally and lands in history as a single step.
  const [preview, setPreview] = useState<string | null>(null);
  const latest = useRef<string | null>(null);

  const show = (next: string | null) => {
    latest.current = next;
    setPreview(next);
  };
  const settle = () => {
    const next = latest.current;
    if (next === null) return;
    show(null);
    if (next !== date) setDate(next);
  };

  return (
    <InlineEdit
      label="Date"
      getText={() => latest.current ?? date}
      parse={(text) => text.trim()}
      onCommit={setDate}
      invalidHint=""
      onDraftKey={stepDate}
      onButtonKeyDown={(e) => {
        const next = stepDate(e, latest.current ?? date);
        if (next === null) return;
        e.preventDefault();
        e.stopPropagation();
        show(next);
      }}
      onButtonKeyUp={(e) => {
        if (e.key === "ArrowUp" || e.key === "ArrowDown") settle();
      }}
      onButtonBlur={settle}
    >
      {preview ?? date}
    </InlineEdit>
  );
}

function EmptyDate() {
  const setDate = useWarStore((s) => s.setDate);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");

  if (!open) {
    return (
      <button type="button" className="hud-date-empty" onClick={() => setOpen(true)}>
        Set date
      </button>
    );
  }
  const finish = () => {
    if (draft.trim()) setDate(draft.trim());
    setOpen(false);
  };
  return (
    <div className="hud-date">
      <span className="hud-edit-field">
        <span aria-hidden className="hud-edit-mirror">
          {draft || "Nov 18, 1939"}
        </span>
        <input
          autoFocus
          className="hud-edit-input"
          aria-label="Date"
          placeholder="Nov 18, 1939"
          size={1}
          spellCheck={false}
          autoComplete="off"
          enterKeyHint="done"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={finish}
          onKeyDown={(e) => {
            if (e.key === "Enter") finish();
            if (e.key === "Escape") setOpen(false);
          }}
        />
      </span>
    </div>
  );
}

export function DateHud() {
  const date = useWarStore((s) => s.scene.date);
  const editable = useHudEditable();
  const painting = usePaintingAttribute();
  const empty = date.trim() === "";

  return (
    <div className="hud hud-datebox" {...painting}>
      {!empty && (
        <div className="hud-date">{editable ? <EditableDate date={date} /> : date}</div>
      )}
      {empty && editable && <EmptyDate />}
      <PipFrame />
    </div>
  );
}
