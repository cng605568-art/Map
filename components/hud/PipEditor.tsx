"use client";

import { ImageUp } from "lucide-react";
import { useEffect, useRef, useState, type RefObject } from "react";
import { Button } from "@/components/ui/Button";
import { Popover } from "@/components/ui/Popover";
import { TextField } from "@/components/ui/TextField";
import { useWarStore } from "@/store/warStore";
import type { PipMedia } from "@/types/war";
import { applyPicture, pictureFromTransfer } from "./pipSource";

interface PipEditorProps {
  pip: PipMedia | null;
  anchorRef: RefObject<HTMLElement | null>;
  onClose(): void;
}

export function PipEditor({ pip, anchorRef, onClose }: PipEditorProps) {
  const setPip = useWarStore((s) => s.setPip);
  const uploaded = pip?.src.startsWith("data:") ?? false;
  const [link, setLink] = useState(pip && !uploaded ? pip.src : "");
  const [caption, setCaption] = useState(pip?.caption ?? "");
  const [error, setError] = useState<{ from: "link" | "file"; message: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const isOpen = useRef(true);

  useEffect(() => {
    isOpen.current = true;
    return () => {
      isOpen.current = false;
    };
  }, []);

  useEffect(() => {
    // Skipped on touch, where it would throw up the keyboard over the stage.
    if (!window.matchMedia("(pointer: fine)").matches) return;
    // The popover is hidden until it has measured itself, so focus one frame later.
    const frame = requestAnimationFrame(() => contentRef.current?.querySelector("input")?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);

  const keepCaption = () => {
    const next = caption.trim();
    if (pip && next !== pip.caption) setPip({ src: pip.src, caption: next });
  };
  const apply = async (picture: File | string) => {
    setBusy(true);
    setError(null);
    const message = await applyPicture(picture, caption.trim());
    if (!isOpen.current) {
      // Closed while the picture was loading, so there is no field left to explain it at.
      if (message) useWarStore.getState().toast("error", message);
      return;
    }
    setBusy(false);
    setError(message ? { from: typeof picture === "string" ? "link" : "file", message } : null);
    if (message === null && typeof picture !== "string") setLink("");
  };

  const errorFrom = (from: "link" | "file") =>
    error?.from === from && (
      <p role="alert" className="text-xs leading-snug text-red-300">
        {error.message}
      </p>
    );

  return (
    <Popover
      open
      label="Picture"
      anchorRef={anchorRef}
      side="bottom"
      className="w-72"
      onClose={() => {
        // An outside press unmounts the field before it can blur.
        keepCaption();
        onClose();
      }}
    >
      <div
        ref={contentRef}
        className="grid gap-3"
        onPaste={(e) => {
          const picture = pictureFromTransfer(e.clipboardData);
          if (!(picture instanceof File)) return;
          e.preventDefault();
          void apply(picture);
        }}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          const picture = pictureFromTransfer(e.dataTransfer);
          if (picture) void apply(picture);
        }}
      >
        <form
          className="grid gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            void apply(link);
          }}
        >
          <div className="flex items-end gap-2">
            <div className="min-w-0 flex-1">
              <TextField
                label="Image link"
                type="text"
                inputMode="url"
                spellCheck={false}
                autoComplete="off"
                placeholder={uploaded ? "Using an uploaded picture" : "https://"}
                value={link}
                aria-invalid={error?.from === "link" ? true : undefined}
                onChange={(e) => {
                  setLink(e.target.value);
                  setError(null);
                }}
              />
            </div>
            <Button type="submit" disabled={busy || !link.trim() || link.trim() === pip?.src}>
              {pip ? "Replace" : "Add"}
            </Button>
          </div>
          {errorFrom("link")}
        </form>

        <div className="grid gap-1.5">
          <Button
            icon={<ImageUp size={15} />}
            disabled={busy}
            onClick={() => fileRef.current?.click()}
          >
            {busy ? "Loading picture" : "Choose a file"}
          </Button>
          <input
            ref={fileRef}
            type="file"
            accept="image/*,.svg"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              // Cleared so choosing the same file twice still fires.
              e.target.value = "";
              if (file) void apply(file);
            }}
          />
          {errorFrom("file") || (
            <p className="text-xs leading-snug text-chrome-400">
              You can also drop or paste a picture on the frame.
            </p>
          )}
        </div>

        <TextField
          label="Caption"
          placeholder="Optional"
          maxLength={120}
          value={caption}
          onChange={(e) => setCaption(e.target.value)}
          onBlur={keepCaption}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            keepCaption();
            onClose();
          }}
        />

        {pip && (
          <div className="border-t border-white/10 pt-3">
            <Button
              variant="danger"
              className="w-full"
              onClick={() => {
                setPip(null);
                onClose();
              }}
            >
              Remove picture
            </Button>
          </div>
        )}
      </div>
    </Popover>
  );
}
