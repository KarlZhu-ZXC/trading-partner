import { PHASE_PRODUCTION_SERVER } from "next/constants.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** @param {string} phase @returns {import("next").NextConfig} */
export default function nextConfig(phase) {
  const distDir = process.env.CONSOLE_BUILD_DIR ?? ".next";
  if (phase === PHASE_PRODUCTION_SERVER) {
    // Capture the artifact being loaded before the server begins accepting requests.
    process.env.TRADING_PARTNER_WEB_BUILD_ID = readFileSync(join(distDir, "BUILD_ID"), "utf8").trim();
  }
  // A first visit must not change the sealed server files used on the next launch.
  return { distDir, experimental: { isrFlushToDisk: false } };
}
