import { defineConfig } from "vitest/config";

// Only the timeouts differ from vitest's defaults. The Postgres suites (PGlite) build a whole database inside a test
// or hook, and with every suite running in parallel that can take longer than the 5 s default.
export default defineConfig({
  test: {
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
