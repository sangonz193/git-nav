import path from "node:path"
import { defineConfig, mergeConfig } from "vite"
import { appConfig } from "../../../packages/app/vite.ts"

export default defineConfig(
  mergeConfig(
    appConfig({ demoBackend: path.resolve(import.meta.dirname, "browser.ts") }),
    {
      build: {
        outDir: path.resolve(import.meta.dirname, "../public/demo"),
        emptyOutDir: true,
      },
    },
  ),
)
