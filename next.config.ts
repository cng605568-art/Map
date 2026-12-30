import type { NextConfig } from "next";

/**
 * Country shapes and the demo keep their names when they are rebuilt, so they cannot be cached
 * for good. An hour without asking, then a day of showing the old copy while fetching the new.
 */
const DATA_CACHE = "public, max-age=3600, stale-while-revalidate=86400";

/** Videos of fights have a number in their name, which changes with what is in them. */
const FIGHT_CACHE = "public, max-age=31536000, immutable";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Otherwise `next dev` writes an AGENTS.md into the project.
  agentRules: false,
  headers: () =>
    [
      { source: "/data/:file*", value: DATA_CACHE },
      { source: "/scenarios/:file*", value: DATA_CACHE },
      { source: "/fights/:file*", value: FIGHT_CACHE },
    ].map(({ source, value }) => ({ source, headers: [{ key: "Cache-Control", value }] })),
};

export default nextConfig;
