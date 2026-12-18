import path from "node:path"
import { defineConfig, mergeConfig } from "vite"
import { appConfig } from "../../packages/app/vite.ts"

export default defineConfig(
  mergeConfig(appConfig(), {
    build: {
      outDir: path.resolve(import.meta.dirname, "dist"),
      emptyOutDir: true,
    },
    server: {
      host: true,
      proxy: {
        // Lets the dev server stand in for `git-nav serve`, so a browser on another device gets
        // hot reloading and the API from a single origin.
        "/api": {
          target: process.env.GIT_NAV_SERVER ?? "http://127.0.0.1:4300",
          changeOrigin: true,
        },
      },
    },
  }),
)
