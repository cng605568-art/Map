"use client";

import { ImagePlus } from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type RefObject,
} from "react";
import { useWarStore } from "@/store/warStore";
import { PipEditor } from "./PipEditor";
import { applyPicture, dragCarriesPicture, pictureFromTransfer } from "./pipSource";
import { useHudEditable } from "./useHudMode";
import { usePipLayers, usePreloadedKeyframePictures } from "./usePipLayers";

/** True while a picture is being dragged anywhere over the window. */
function usePictureDrag(): boolean {
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    let timer = 0;
    const stop = () => {
      window.clearTimeout(timer);
      setDragging(false);
    };
    // dragover repeats while the pointer is inside; its silence is a more
    // reliable "left the window" signal than counting enter and leave events.
    const onDragOver = (e: globalThis.DragEvent) => {
      if (!e.dataTransfer || !dragCarriesPicture(e.dataTransfer)) return;
      // A near miss must not make the browser open the picture and leave the app.
      const field = e.target instanceof Element && e.target.closest("input, textarea");
      if (!e.defaultPrevented && !field) {
        e.preventDefault();
        e.dataTransfer.dropEffect = "none";
      }
      setDragging(true);
      window.clearTimeout(timer);
      timer = window.setTimeout(stop, 500);
    };
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("drop", stop, true);
    window.addEventListener("dragend", stop);
    return () => {
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("drop", stop, true);
      window.removeEventListener("dragend", stop);
      stop();
    };
  }, []);

  return dragging;
}

interface PipButtonProps {
  hasImage: boolean;
  /** The scene has a picture, but it cannot be shown. */
  failed: boolean;
  loading: boolean;
  anchorRef: RefObject<HTMLButtonElement | null>;
  expanded: boolean;
  onOpen(): void;
}

/** The editing surface: an invisible layer over a picture, or the empty placeholder. */
function PipButton({ hasImage, failed, loading, anchorRef, expanded, onOpen }: PipButtonProps) {
  const dragging = usePictureDrag();
  const toast = useWarStore((s) => s.toast);

  const receive = async (event: DragEvent | ClipboardEvent, data: DataTransfer) => {
    const picture = pictureFromTransfer(data);
    if (!picture) return;
    event.preventDefault();
    const caption = useWarStore.getState().scene.pip?.caption ?? "";
    const message = await applyPicture(picture, caption);
    if (message) toast("error", message);
  };
  const shared = {
    ref: anchorRef,
    type: "button" as const,
    "aria-haspopup": "dialog" as const,
    "aria-expanded": expanded,
    onClick: onOpen,
    onDragOver: (e: DragEvent) => {
      if (dragCarriesPicture(e.dataTransfer)) e.preventDefault();
    },
    onDrop: (e: DragEvent) => void receive(e, e.dataTransfer),
    onPaste: (e: ClipboardEvent) => void receive(e, e.clipboardData),
  };

  if (hasImage) {
    return (
      <button {...shared} className="hud-pip-hit">
        <span className="hud-pip-label">Edit picture</span>
        {dragging && <span className="hud-pip-drop">Drop to replace</span>}
      </button>
    );
  }
  return (
    <button
      {...shared}
      className="hud-pip-empty"
      data-size={dragging ? "frame" : undefined}
      data-tone={failed && !dragging ? "error" : undefined}
    >
      {!failed && <ImagePlus aria-hidden size={15} className="shrink-0" />}
      {dragging
        ? "Drop picture here"
        : failed
          ? "This picture did not load. Click to replace it."
          : loading
            ? "Loading picture"
            : "Add picture"}
    </button>
  );
}

export function PipFrame() {
  const pip = useWarStore((s) => s.scene.pip);
  const editable = useHudEditable();
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const src = pip?.src ?? "";
  const { images, captions, failed, leaving, settleImage, dropCaption, clear } = usePipLayers(
    src,
    pip?.caption ?? "",
  );
  usePreloadedKeyframePictures();

  // Never let the popover come back by itself after cinema mode or playback.
  useEffect(() => {
    if (!editable) setOpen(false);
  }, [editable]);

  const hasImage = images.length > 0;
  const button = editable && (
    <PipButton
      hasImage={hasImage}
      failed={failed}
      loading={src !== "" && !hasImage}
      anchorRef={anchorRef}
      expanded={open}
      onOpen={() => setOpen((value) => !value)}
    />
  );

  return (
    <>
      {hasImage ? (
        <figure
          className="hud-pip border border-white/40 shadow-xl"
          data-leaving={leaving || undefined}
          onAnimationEnd={(e) => {
            if (leaving && e.target === e.currentTarget) clear();
          }}
        >
          {images.map((layer) => (
            // Any host or a data URL, already decoded: next/image adds nothing.
            // eslint-disable-next-line @next/next/no-img-element
            <img
              key={layer.key}
              src={layer.value}
              alt=""
              draggable={false}
              className="hud-pip-image"
              data-motion={layer.first ? "push" : "cross"}
              onAnimationEnd={(e) => {
                if (e.animationName === "hud-pip-in") settleImage(layer.key);
              }}
            />
          ))}
          {captions.map((layer, index) => {
            if (!layer.value) return null;
            const replaced = index < captions.length - 1;
            return (
              <figcaption
                key={layer.key}
                className="hud-pip-caption"
                aria-hidden={replaced || undefined}
                data-leaving={replaced || undefined}
                onAnimationEnd={() => {
                  if (replaced) dropCaption(layer.key);
                }}
              >
                {layer.value}
              </figcaption>
            );
          })}
          {!leaving && button}
        </figure>
      ) : (
        button
      )}
      {open && editable && (
        <PipEditor pip={pip} anchorRef={anchorRef} onClose={() => setOpen(false)} />
      )}
    </>
  );
}
