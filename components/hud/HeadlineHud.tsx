"use client";

import { useState } from "react";
import { FlagImage } from "@/components/ui/FlagImage";
import { useWarStore } from "@/store/warStore";
import type { Headline } from "@/types/war";
import { InlineEdit } from "./InlineEdit";
import { useHudEditable, usePaintingAttribute } from "./useHudMode";
import "./hud.css";

function EditableText({ headline }: { headline: Headline }) {
  const setHeadline = useWarStore((s) => s.setHeadline);
  return (
    <InlineEdit
      label="Headline"
      getText={() => headline.text}
      // Clearing the text takes the whole line away.
      parse={(text) => text.trim()}
      onCommit={(text) => setHeadline(text ? { ...headline, text } : null)}
      invalidHint=""
    >
      {headline.text}
    </InlineEdit>
  );
}

/** A line of news across the bottom, like the banner of a news broadcast. */
export function HeadlineHud() {
  const headline = useWarStore((s) => s.scene.headline ?? null);
  const editable = useHudEditable();
  const painting = usePaintingAttribute();
  // Kept while it fades out.
  const [shown, setShown] = useState<Headline | null>(headline);
  if (headline && headline !== shown) setShown(headline);
  if (!shown) return null;

  return (
    <div
      key={shown.text}
      className="hud-headline"
      data-leaving={headline ? undefined : true}
      onAnimationEnd={() => {
        if (!headline) setShown(null);
      }}
      {...painting}
    >
      {shown.flag && (
        <span className="hud-headline__flag">
          <FlagImage flag={shown.flag} />
        </span>
      )}
      <span className="hud-headline__text">
        {editable && headline ? <EditableText headline={shown} /> : shown.text}
      </span>
    </div>
  );
}
