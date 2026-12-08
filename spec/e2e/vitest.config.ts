// The browser journeys (pnpm test:e2e): Chromium through Playwright against
// the started API, which serves the built web app (apps/web/dist). Not part
// of `pnpm test`: it needs the build and a browser on the machine.
import { fileURLToPath } from "node:url"
import { defineConfig } from "vitest/config"

export default defineConfig({
  root: fileURLToPath(new URL("../../", import.meta.url)),
  test: {
    include: ["spec/e2e/**/*.e2e.ts"],
    globalSetup: ["spec/globalSetup.ts"],
    env: { LANG: "C.UTF-8", LC_ALL: "C.UTF-8" },
    testTimeout: 180_000,
    hookTimeout: 180_000,
  },
})
