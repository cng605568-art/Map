"use client";

import { X } from "lucide-react";
import { useEffect, useRef } from "react";
import { IconButton } from "@/components/ui/IconButton";
import { useWarStore } from "@/store/warStore";
import { FactionList } from "./panels/FactionList";
import {
  INSPECTOR_ID,
  INSPECTOR_TOGGLE_ID,
  NARROW_QUERY,
  useInspectorStore,
} from "./panels/inspectorStore";
import { SettingsPanel } from "./panels/SettingsPanel";
import { ToolOptions } from "./panels/ToolOptions";
import "./editor.css";

/**
 * Right-hand column on a desktop, a non-modal sheet on a phone or tablet: the
 * map stays live beside it, so a colour or radius can be judged while editing.
 */
export function Inspector() {
  const sheetOpen = useInspectorStore((s) => s.sheetOpen);
  const setInspector = useInspectorStore((s) => s.setInspector);
  const tool = useWarStore((s) => s.tool);
  const ref = useRef<HTMLElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);

  // The options of a tool that was just picked must not stay scrolled out of sight.
  useEffect(() => {
    scrollerRef.current?.scrollTo({ top: 0 });
  }, [tool]);

  useEffect(() => {
    if (sheetOpen && window.matchMedia(NARROW_QUERY).matches) {
      ref.current?.focus({ preventScroll: true });
    }
  }, [sheetOpen]);

  const close = () => {
    setInspector({ sheetOpen: false });
    document.getElementById(INSPECTOR_TOGGLE_ID)?.focus();
  };

  return (
    <aside
      ref={ref}
      id={INSPECTOR_ID}
      aria-label="Inspector"
      tabIndex={-1}
      data-popover-edge
      data-open={sheetOpen || undefined}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !sheetOpen) return;
        e.stopPropagation();
        close();
      }}
      className="inspector flex min-h-0 flex-col border-l border-white/10 bg-chrome-900 outline-none [grid-area:inspector]"
    >
      <header className="inspector-header items-center justify-between border-b border-white/10 pr-1 pl-4">
        <span className="text-[15px] font-semibold">Inspector</span>
        <IconButton label="Close inspector" size="lg" onClick={close}>
          <X size={18} aria-hidden />
        </IconButton>
      </header>
      <div
        ref={scrollerRef}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
      >
        <div className="inspector-body">
          <ToolOptions />
          <FactionList />
          <SettingsPanel />
        </div>
      </div>
    </aside>
  );
}
