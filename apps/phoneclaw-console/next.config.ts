import type { NextConfig } from "next";

/**
 * Companion surface only. It reads generated artifacts at build time and holds
 * no control-plane authority: no ledger, no device state, no credentials.
 */
const nextConfig: NextConfig = {
  reactStrictMode: true,
};

export default nextConfig;
