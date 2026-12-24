"use client";

import { ChevronRight, Save } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { cx } from "@/lib/utils";
import { useWarStore } from "@/store/warStore";
import {
  hasUnsavedWork,
  importProject,
  loadDemoProject,
  saveProject,
  startBlankProject,
  useEditorUi,
} from "./projectActions";

interface ChoiceProps {
  title: string;
  detail: string;
  disabled: boolean;
  autoFocus?: boolean;
  onClick(): void;
}

function Choice({ title, detail, disabled, autoFocus, onClick }: ChoiceProps) {
  return (
    <button
      type="button"
      disabled={disabled}
      data-autofocus={autoFocus || undefined}
      onClick={onClick}
      className="group flex w-full items-center gap-3 border-t border-white/10 px-4 py-3 text-left transition-colors enabled:hover:bg-white/5 enabled:active:bg-white/10 focus-visible:-outline-offset-2! disabled:opacity-50"
    >
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className="text-sm font-medium text-white">{title}</span>
        <span className="text-[13px] leading-snug text-chrome-400">{detail}</span>
      </span>
      <ChevronRight
        size={16}
        aria-hidden
        className="shrink-0 text-chrome-400 group-hover:text-white"
      />
    </button>
  );
}

function NewProjectForm({ onDone }: { onDone(): void }) {
  const projectName = useWarStore((s) => s.projectName);
  // Asked once: the row should not vanish the moment its own button has done its job.
  const [atRisk] = useState(hasUnsavedWork);
  const [saved, setSaved] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadDemo = async () => {
    setLoading(true);
    setError(null);
    try {
      await loadDemoProject();
      onDone();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The demo could not be loaded.");
      setLoading(false);
    }
  };

  return (
    <>
      {atRisk && (
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4">
          <p className="flex-1 basis-64 text-[13px] leading-relaxed text-pretty text-chrome-300">
            This replaces <span className="break-words text-white">{projectName}</span> and its
            keyframes, and it cannot be undone. Save a file first to keep them.
          </p>
          <Button
            icon={<Save size={16} aria-hidden />}
            disabled={saved}
            data-autofocus
            onClick={() => setSaved(saveProject())}
          >
            {saved ? "Saved" : "Save project file"}
          </Button>
        </div>
      )}
      {error && (
        <p role="alert" className="pb-4 text-[13px] text-red-300">
          {error}
        </p>
      )}
      {/* The extra pixel tucks the first hairline under the header's own. */}
      <div className={cx("-mx-4 -mb-4", !atRisk && "-mt-[17px]")}>
        <Choice
          autoFocus={!atRisk}
          title="Blank map"
          detail="Three factions to rename, no territory and no keyframes."
          disabled={loading}
          onClick={() => {
            startBlankProject();
            onDone();
          }}
        />
        <Choice
          title={loading ? "Loading the demo" : "Load the demo: Europe, 1939"}
          detail="A finished time-lapse to play, take apart and paint over."
          disabled={loading}
          onClick={() => void loadDemo()}
        />
      </div>
    </>
  );
}

export function NewProjectDialog() {
  const open = useEditorUi((s) => s.dialog?.type === "new");
  const close = useEditorUi((s) => s.close);
  const onClose = () => close("new");
  return (
    <Dialog open={open} onClose={onClose} title="New project" className="!w-[min(520px,calc(100vw-32px))]">
      <NewProjectForm onDone={onClose} />
    </Dialog>
  );
}

/** Shown only when opening a file would throw away work that is in no file. */
export function OpenProjectDialog() {
  const file = useEditorUi((s) => (s.dialog?.type === "open" ? s.dialog.file : null));
  const close = useEditorUi((s) => s.close);
  const projectName = useWarStore((s) => s.projectName);
  const onClose = () => close("open");
  const openFile = () => {
    onClose();
    if (file) void importProject(file);
  };
  return (
    <Dialog
      open={file !== null}
      onClose={onClose}
      title="Open project"
      className="!w-[min(480px,calc(100vw-32px))]"
    >
      <p className="text-[13px] leading-relaxed text-pretty text-chrome-300">
        <span className="break-words text-white">{file?.name}</span> will replace{" "}
        <span className="break-words text-white">{projectName}</span>, which has changes that are not
        saved to a file.
      </p>
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <Button variant="quiet" onClick={onClose}>
          Cancel
        </Button>
        <Button onClick={openFile}>Open without saving</Button>
        <Button
          variant="accent"
          data-autofocus
          onClick={() => {
            if (saveProject()) openFile();
          }}
        >
          Save, then open
        </Button>
      </div>
    </Dialog>
  );
}
