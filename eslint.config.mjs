import { fileURLToPath } from "node:url"
import js from "@eslint/js"
import tseslint from "typescript-eslint"
import { defineConfig, includeIgnoreFile } from "eslint/config"
import desktop from "./apps/desktop/eslint.part.js"
import site from "./apps/site/eslint.part.js"
import app from "./packages/app/eslint.part.js"
import cli from "./packages/cli/eslint.part.js"
import shadcn from "./packages/shadcn/eslint.part.js"

export default defineConfig([
  includeIgnoreFile(fileURLToPath(new URL(".gitignore", import.meta.url))),
  {
    files: ["**/*.{ts,tsx}"],
    extends: [js.configs.recommended, tseslint.configs.recommended],
  },
  desktop,
  site,
  app,
  cli,
  shadcn,
])
