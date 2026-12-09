import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    include: ["packages/*/test/**/*.test.ts", "modules/*/test/**/*.test.ts", "apps/*/test/**/*.test.ts", "spec/**/*.test.ts"],
    // One Postgres and one OpenFGA container for the whole run.
    globalSetup: ["spec/globalSetup.ts"],
    // hledger reads journals as UTF-8 only under a UTF-8 locale.
    env: { LANG: "C.UTF-8", LC_ALL: "C.UTF-8" },
    testTimeout: 120_000,
    hookTimeout: 180_000,
  },
})
