import { ChevronDown } from "lucide-react";
import { useId, type ReactNode } from "react";
import { cx } from "@/lib/utils";

interface SectionProps {
  title: string;
  /** Pass both to make the section collapsible. */
  open?: boolean;
  onToggle?(open: boolean): void;
  /** Let rows run to the panel edges. */
  flush?: boolean;
  className?: string;
  children: ReactNode;
}

/** One hairline-separated block of the inspector. */
export function Section({
  title,
  open = true,
  onToggle,
  flush,
  className,
  children,
}: SectionProps) {
  const id = useId();
  return (
    <section aria-labelledby={id} className={cx("border-b border-white/8", className)}>
      <div className="flex h-10 items-center px-4">
        <h2 id={id} className="min-w-0 flex-1 text-[13px] font-semibold text-chrome-100">
          {onToggle ? (
            <button
              type="button"
              aria-expanded={open}
              aria-controls={`${id}-body`}
              onClick={(e) => {
                const section = e.currentTarget.closest("section");
                onToggle(!open);
                // Next frame, once the body is there to be scrolled to.
                if (!open) requestAnimationFrame(() => section?.scrollIntoView({ block: "nearest" }));
              }}
              className="group flex h-10 w-full items-center justify-between text-left"
            >
              {title}
              <ChevronDown
                size={16}
                aria-hidden
                className={cx(
                  // On the same centre line as the chevrons of the faction rows.
                  "-mr-0.5 text-chrome-400 transition group-hover:text-white",
                  open && "rotate-180",
                )}
              />
            </button>
          ) : (
            title
          )}
        </h2>
      </div>
      <div id={`${id}-body`} hidden={!open} className={cx("pb-4", !flush && "px-4")}>
        {open && children}
      </div>
    </section>
  );
}

/** Label on the left, control on the right, on the same grid throughout the panel. */
export function PropertyRow({
  label,
  align = "center",
  children,
}: {
  label: string;
  align?: "center" | "start";
  children: ReactNode;
}) {
  return (
    <div
      className={cx(
        "grid grid-cols-[68px_minmax(0,1fr)] gap-x-2",
        align === "center" ? "items-center" : "items-start",
      )}
    >
      {/* The control carries its own accessible name. */}
      <span aria-hidden className={cx("text-[13px] text-chrome-400", align === "start" && "field-label")}>
        {label}
      </span>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

export function Hint({ children, className }: { children: ReactNode; className?: string }) {
  return <p className={cx("text-xs leading-[1.45] text-chrome-400", className)}>{children}</p>;
}

export function Key({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-grid h-[18px] min-w-[18px] place-items-center rounded-[3px] border border-white/15 px-1 font-sans text-[11px] leading-none text-chrome-300">
      {children}
    </kbd>
  );
}
