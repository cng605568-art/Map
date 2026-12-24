import type { MetadataRoute } from "next";
import { APP_NAME } from "@/lib/constants";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: APP_NAME,
    short_name: "Frontline",
    description:
      "Paint frontlines on satellite imagery, watch countries fight, and record war time-lapses keyframe by keyframe.",
    id: "/",
    start_url: "/",
    display: "standalone",
    orientation: "any",
    background_color: "#07090c",
    theme_color: "#07090c",
    icons: [
      { src: "/icon.svg", sizes: "any", type: "image/svg+xml" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
      // The mark sits inside the circle that Android may crop to.
      { src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
