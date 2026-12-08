// The web app: plain React, built to dist/, which the API serves at / (same
// origin, so the session cookie just works). In dev, Vite serves the app and
// passes the API's paths through to it.
import { defineConfig } from "vite"

const api = process.env.EGRE_API_URL ?? "http://127.0.0.1:3000"

export default defineConfig({
  esbuild: { jsx: "automatic" },
  build: { outDir: "dist", emptyOutDir: true },
  server: {
    proxy: {
      "/v1": api,
      "/api/auth": api,
      "/healthz": api,
    },
  },
})
