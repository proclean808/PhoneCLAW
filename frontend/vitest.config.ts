import { defineConfig } from "vitest/config";
import path from "node:path";

// Scoped to the pure logic modules — retrieval ranking, title derivation.
// React Native components need the Metro/babel transform chain and are
// verified in a browser instead; pulling that in here would trade fast,
// dependable unit tests for a slow and fragile setup.
export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
  resolve: {
    alias: { "@": path.resolve(__dirname, ".") },
  },
});
