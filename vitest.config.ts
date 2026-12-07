import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    include: ["packages/*/test/**/*.test.ts", "apps/*/test/**/*.test.ts", "spec/**/*.test.ts"],
    testTimeout: 120_000,
    hookTimeout: 180_000,
  },
})
