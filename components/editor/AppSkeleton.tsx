import { APP_NAME } from "@/lib/constants";
import { cx } from "@/lib/utils";
import { BrandMark } from "./BrandMark";
import "./editor.css";
import "./mobile.css";
import "./topbar.css";

/**
 * The editor's empty frame, with every panel where it is going to be. Shown while
 * the code loads, then over the editor until there is a project in it.
 */
export function AppSkeleton({ overlay }: { overlay?: boolean }) {
  return (
    <div className={cx("app-frame", overlay && "fixed inset-0 z-[80]")}>
      <div className="topbar flex h-11 items-center gap-2 border-b border-white/10 bg-chrome-900 pl-3.5 [grid-area:top]">
        <BrandMark size={20} />
        <span className="topbar-wordmark">{APP_NAME}</span>
      </div>
      <div className="rail border-r border-white/10 bg-chrome-900 [grid-area:rail]" />
      <div className="grid place-items-center bg-chrome-950 [grid-area:stage]">
        <p role="status" className="js-only text-[13px] text-chrome-300">
          Loading the editor
        </p>
        <noscript>
          <style>{".js-only{display:none}"}</style>
          <p className="max-w-80 px-4 text-center text-[13px] text-chrome-300">
            {APP_NAME} draws its map with JavaScript, which is turned off here. Allow it for this
            site, then reload the page.
          </p>
        </noscript>
      </div>
      <div className="inspector border-l border-white/10 bg-chrome-900 [grid-area:inspector]" />
      <div className="quickbar" />
      <div className="dock-skeleton border-t border-white/10 bg-chrome-900 [grid-area:dock]" />
    </div>
  );
}
