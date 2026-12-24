"use client";

import { useState } from "react";
import { BrandMark } from "@/components/editor/BrandMark";
import { Button } from "@/components/ui/Button";

type Step = "idle" | "confirm" | "working";

export default function ErrorPage({ error }: { error: unknown }) {
  const [step, setStep] = useState<Step>("idle");
  const [note, setNote] = useState<string | null>(null);

  // Imported on demand: if one of these modules is what broke, the page still renders.
  const saveCopy = async () => {
    try {
      const { downloadProject } = await import("@/lib/projectIO");
      downloadProject();
      setNote("The project file is in your downloads.");
    } catch {
      setNote("The project could not be saved to a file.");
    }
  };
  const reset = async () => {
    setStep("working");
    try {
      const { clearAutosave } = await import("@/lib/autosave");
      await clearAutosave();
    } finally {
      window.location.reload();
    }
  };

  const detail = error instanceof Error ? error.message : "";

  return (
    <main className="grid h-dvh place-items-center overflow-y-auto bg-chrome-950 p-6">
      <div className="w-full max-w-[440px]">
        <BrandMark size={28} />
        <h1 className="mt-5 text-xl font-semibold text-white">The editor stopped working</h1>
        <p className="mt-2 text-sm leading-relaxed text-chrome-300">
          Your last autosaved project is still in this browser. Reload to carry on from it. If the
          same thing happens again, the saved project itself may be the cause: save a copy, then
          reset it.
        </p>
        {detail && (
          <p className="mt-4 border-l-2 border-chrome-600 pl-3 text-[13px] break-words text-chrome-400">
            {detail}
          </p>
        )}
        <div className="mt-6 flex flex-wrap gap-2">
          <Button variant="accent" onClick={() => window.location.reload()}>
            Reload
          </Button>
          <Button onClick={() => void saveCopy()}>Save a copy</Button>
          {step === "idle" && (
            <Button variant="danger" onClick={() => setStep("confirm")}>
              Reset saved project
            </Button>
          )}
        </div>
        {step !== "idle" && (
          <div role="alert" className="mt-5 border-t border-white/10 pt-4">
            <p className="text-sm leading-relaxed text-chrome-300">
              This deletes the project stored in this browser and starts again. Files you have saved
              are not touched.
            </p>
            <div className="mt-3 flex gap-2">
              <Button variant="danger" disabled={step === "working"} onClick={() => void reset()}>
                Delete it and reload
              </Button>
              <Button variant="quiet" disabled={step === "working"} onClick={() => setStep("idle")}>
                Cancel
              </Button>
            </div>
          </div>
        )}
        <p role="status" className="mt-4 min-h-5 text-[13px] text-chrome-300">
          {note}
        </p>
      </div>
    </main>
  );
}
