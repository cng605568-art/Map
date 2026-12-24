import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import type { ReactNode } from "react";
import { APP_NAME } from "@/lib/constants";
import "maplibre-gl/dist/maplibre-gl.css";
import "./globals.css";

const archivo = localFont({
  src: "./fonts/Archivo.woff2",
  variable: "--font-archivo",
  weight: "100 900",
  display: "swap",
  declarations: [{ prop: "font-stretch", value: "62% 125%" }],
});

const DESCRIPTION =
  "Paint frontlines on satellite imagery, track casualties and record war time-lapses keyframe by keyframe.";

/** Vercel names the production domain at build time. Elsewhere, link previews need it set by hand. */
const PRODUCTION_HOST = process.env.VERCEL_PROJECT_PRODUCTION_URL;

export const metadata: Metadata = {
  metadataBase: new URL(PRODUCTION_HOST ? `https://${PRODUCTION_HOST}` : "http://localhost:3000"),
  title: APP_NAME,
  description: DESCRIPTION,
  applicationName: APP_NAME,
  openGraph: { type: "website", siteName: APP_NAME, title: APP_NAME, description: DESCRIPTION, url: "/" },
  twitter: { card: "summary_large_image" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  // The map runs under a notch in cinema mode; globals.css keeps the controls clear of it.
  viewportFit: "cover",
  // Lifts the panels at the lower edge above an on-screen keyboard instead of hiding them.
  interactiveWidget: "resizes-content",
  colorScheme: "dark",
  themeColor: "#07090c",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={archivo.variable}>
      <body className="font-sans">{children}</body>
    </html>
  );
}
