import type { Metadata } from "next";
import Link from "next/link";
import { BrandMark } from "@/components/editor/BrandMark";
import { APP_NAME } from "@/lib/constants";

export const metadata: Metadata = { title: `Page not found - ${APP_NAME}` };

export default function NotFound() {
  return (
    <main className="grid h-dvh place-items-center bg-chrome-950 p-6">
      <div className="w-full max-w-[440px]">
        <BrandMark size={28} />
        <h1 className="mt-5 text-xl font-semibold text-white">There is no page here</h1>
        <p className="mt-2 text-sm leading-relaxed text-chrome-300">
          Everything in {APP_NAME} happens on one page.{" "}
          <Link href="/" className="text-white underline underline-offset-4 hover:text-accent">
            Go to the map
          </Link>
        </p>
      </div>
    </main>
  );
}
