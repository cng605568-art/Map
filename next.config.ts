import type { NextConfig } from "next";

/**
 * Country shapes and the demo keep their names when they are rebuilt, so they cannot be cached
 * for good. An hour without asking, then a day of showing the old copy while fetching the new.
 */
const DATA_CACHE = "public, max-age=3600, stale-while-revalidate=86400";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Otherwise `next dev` writes an AGENTS.md into the project.
  agentRules: false,
  headers: () =>
    ["/data/:file*", "/scenarios/:file*"].map((source) => ({
      source,
      headers: [{ key: "Cache-Control", value: DATA_CACHE }],
    })),
};

export default nextConfig;
